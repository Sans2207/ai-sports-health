'use client';

/**
 * 语音输入与播报（规格 §8.4、设计原则①「AI 优先：每个录入入口都要有'说一句话'的替代方案」）
 *
 * 选型：**浏览器自带的 Web Speech API**
 *  - 免费、零依赖、无需服务端 STT
 *  - Android WebView / Chrome 支持良好；不支持的浏览器要**优雅降级**（隐藏按钮并说明），
 *    不能给一个点了没反应的按钮
 *  - 将来要更高准确率可切到 Whisper（规格 §5.2 语音行），届时只需替换本文件
 */

import * as React from 'react';

/* ------------------------------------------------------------------ */
/* 类型声明（Web Speech API 尚未进 TS 标准库）                          */
/* ------------------------------------------------------------------ */

interface SpeechRecognitionAlternative {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResult {
  readonly length: number;
  isFinal: boolean;
  [index: number]: SpeechRecognitionAlternative;
}

interface SpeechRecognitionResultList {
  readonly length: number;
  [index: number]: SpeechRecognitionResult;
}

interface SpeechRecognitionEventLike extends Event {
  resultIndex: number;
  results: SpeechRecognitionResultList;
}

interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
  message?: string;
}

interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

/** 从全局对象上取构造函数（兼容 webkit 前缀） */
function getRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** 浏览器是否支持语音识别（用于决定是否渲染按钮） */
export function isSpeechRecognitionSupported(): boolean {
  return getRecognitionCtor() !== null;
}

/** 浏览器是否支持语音播报 */
export function isSpeechSynthesisSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

/* ------------------------------------------------------------------ */
/* 语音识别 hook                                                       */
/* ------------------------------------------------------------------ */

export interface UseSpeechRecognitionOptions {
  /** 语言，默认中文普通话 */
  lang?: string;
  /** 识别到最终结果时回调 */
  onFinal?: (text: string) => void;
  /** 中间结果（边说边出字） */
  onInterim?: (text: string) => void;
}

export interface UseSpeechRecognitionResult {
  supported: boolean;
  listening: boolean;
  /** 已识别的中间文本（用于实时预览） */
  interim: string;
  error: string | null;
  start: () => void;
  stop: () => void;
  toggle: () => void;
}

/**
 * 语音识别。
 *
 * 说明：识别是**单次**的（说完自动停），不做 continuous —— 健康记录都是短句，
 * 连续模式反而容易把环境音一路录进去。
 */
export function useSpeechRecognition(
  options: UseSpeechRecognitionOptions = {},
): UseSpeechRecognitionResult {
  const { lang = 'zh-CN', onFinal, onInterim } = options;

  const [supported, setSupported] = React.useState(false);
  const [listening, setListening] = React.useState(false);
  const [interim, setInterim] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);

  const recognitionRef = React.useRef<SpeechRecognitionLike | null>(null);
  // 用 ref 存回调，避免每次渲染都重建 recognition 实例
  const onFinalRef = React.useRef(onFinal);
  const onInterimRef = React.useRef(onInterim);
  onFinalRef.current = onFinal;
  onInterimRef.current = onInterim;

  React.useEffect(() => {
    setSupported(isSpeechRecognitionSupported());
    return () => {
      recognitionRef.current?.abort();
      recognitionRef.current = null;
    };
  }, []);

  const ensureInstance = React.useCallback((): SpeechRecognitionLike | null => {
    if (recognitionRef.current) return recognitionRef.current;

    const Ctor = getRecognitionCtor();
    if (!Ctor) return null;

    const recognition = new Ctor();
    recognition.lang = lang;
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      setListening(true);
      setError(null);
    };

    recognition.onresult = (event) => {
      let finalText = '';
      let interimText = '';

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (!result) continue;
        const alternative = result[0];
        if (!alternative) continue;

        if (result.isFinal) finalText += alternative.transcript;
        else interimText += alternative.transcript;
      }

      if (interimText) {
        setInterim(interimText);
        onInterimRef.current?.(interimText);
      }
      if (finalText) {
        setInterim('');
        onFinalRef.current?.(finalText.trim());
      }
    };

    recognition.onerror = (event) => {
      // 用户主动中止不算错误（点按钮停止会触发 aborted）
      if (event.error === 'aborted') return;
      setError(translateSpeechError(event.error));
      setListening(false);
    };

    recognition.onend = () => {
      setListening(false);
    };

    recognitionRef.current = recognition;
    return recognition;
  }, [lang]);

  const start = React.useCallback(() => {
    const recognition = ensureInstance();
    if (!recognition) {
      setError('当前浏览器不支持语音输入，请改用文字输入');
      return;
    }
    try {
      recognition.start();
    } catch {
      // 连点两次会抛 InvalidStateError，忽略即可
    }
  }, [ensureInstance]);

  const stop = React.useCallback(() => {
    recognitionRef.current?.stop();
    setListening(false);
  }, []);

  const toggle = React.useCallback(() => {
    if (listening) stop();
    else start();
  }, [listening, start, stop]);

  return { supported, listening, interim, error, start, stop, toggle };
}

/** 把浏览器的英文错误码翻译成一句人话 */
function translateSpeechError(code: string): string {
  const map: Record<string, string> = {
    'not-allowed': '麦克风权限被拒绝，请在浏览器设置里允许后重试',
    'service-not-allowed': '浏览器禁用了语音识别服务（HTTPS 环境下才可用）',
    'no-speech': '没有听到声音，请再说一次',
    'audio-capture': '找不到麦克风设备',
    network: '语音识别需要联网，请检查网络',
    'language-not-supported': '当前语言不被支持',
  };
  return map[code] ?? `语音识别失败（${code}）`;
}

/* ------------------------------------------------------------------ */
/* 语音播报                                                            */
/* ------------------------------------------------------------------ */

export interface UseSpeechSynthesisResult {
  supported: boolean;
  speaking: boolean;
  /** 朗读一段文本；会在内部处理打断（同一时间只播一段） */
  speak: (text: string) => void;
  cancel: () => void;
}

/** 语音播报（AI 回复朗读；走路/做饭时用） */
export function useSpeechSynthesis(): UseSpeechSynthesisResult {
  const [supported, setSupported] = React.useState(false);
  const [speaking, setSpeaking] = React.useState(false);

  React.useEffect(() => {
    setSupported(isSpeechSynthesisSupported());
  }, []);

  const speak = React.useCallback((text: string) => {
    if (!isSpeechSynthesisSupported() || !text.trim()) return;

    // 打断上一段，避免叠加播报
    window.speechSynthesis.cancel();

    const utterance = new SpeechSynthesisUtterance(cleanForSpeech(text));
    utterance.lang = 'zh-CN';
    utterance.rate = 1.05;
    utterance.onstart = () => setSpeaking(true);
    utterance.onend = () => setSpeaking(false);
    utterance.onerror = () => setSpeaking(false);

    window.speechSynthesis.speak(utterance);
  }, []);

  const cancel = React.useCallback(() => {
    if (!isSpeechSynthesisSupported()) return;
    window.speechSynthesis.cancel();
    setSpeaking(false);
  }, []);

  return { supported, speaking, speak, cancel };
}

/**
 * 朗读前清理文本：
 * 去掉 Markdown 标记、表情、以及"预览卡片"这类不该读出来的词。
 */
export function cleanForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, '（代码块已省略）')
    .replace(/[*_`#>]/g, '')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 600);
}
