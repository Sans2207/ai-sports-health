/**
 * 全局状态唯一约定（学自 AstroBox 的教训：19 个模块手搓 4 种订阅写法，每加一处
 * 状态就重踩一次坑）。统一走这里的 createStore / useStore / useStoreSelector：
 *
 *  - 外部事件源（EventSource、matchMedia、window 事件、轮询）**只绑一次**：
 *    放进 `onActive`，第一个订阅者到来时激活、最后一个离开时清理。
 *    禁止在消费组件的 useEffect 里各挂一份监听。
 *  - `getSnapshot` 必须返回「值不变则引用不变」的快照；每帧新对象会让所有消费者重渲染。
 *  - 只关心某个标量时用 `useStoreSelector`（按值比较）。
 *  - 高频量（手势/进度）进 store，不进 Context。
 */
import { useCallback, useSyncExternalStore } from 'react';

export interface Store<T> {
  get(): T;
  set(next: T): void;
  update(patch: (prev: T) => T): void;
  subscribe(onChange: () => void): () => void;
  /** 组件侧：返回整个快照（引用稳定才不触发多余渲染） */
  use(): T;
  /** 组件侧：只取一个标量，按值比较 */
  useSelect<S>(selector: (s: T) => S): S;
}

export interface CreateStoreOptions<T> {
  /** 第一个订阅者到来时调用；返回的函数在最后一个订阅者离开时调用（清理外部监听） */
  onActive?: (store: Store<T>) => (() => void) | void;
}

export function createStore<T>(initial: T, options: CreateStoreOptions<T> = {}): Store<T> {
  let state = initial;
  const listeners = new Set<() => void>();
  let teardown: (() => void) | null = null;

  const subscribe = (onChange: () => void) => {
    listeners.add(onChange);
    if (listeners.size === 1 && options.onActive) {
      teardown = options.onActive(store) ?? null;
    }
    return () => {
      listeners.delete(onChange);
      if (listeners.size === 0 && teardown) {
        teardown();
        teardown = null;
      }
    };
  };

  const get = () => state;

  const notify = () => {
    for (const l of listeners) l();
  };

  const set = (next: T) => {
    state = next;
    notify();
  };

  const update = (patch: (prev: T) => T) => set(patch(state));

  const store: Store<T> = {
    get,
    set,
    update,
    subscribe,
    use: () => useSyncExternalStore(subscribe, get, get),
    useSelect: <S,>(selector: (s: T) => S): S => {
      const stable = useCallback(() => selector(store.get()), [selector]);
      return useSyncExternalStore(subscribe, stable, stable);
    },
  };
  return store;
}

/** 按标量字段做浅比较的快照更新助手：{...prev, ...patch} 只在浅层相等时保持引用不变 */
export function shallowSet<T extends Record<string, unknown>>(store: Store<T>, patch: Partial<T>): void {
  store.update((prev) => {
    let changed = false;
    for (const key of Object.keys(patch) as Array<keyof T>) {
      if (prev[key] !== patch[key]) {
        changed = true;
        break;
      }
    }
    return changed ? { ...prev, ...patch } : prev;
  });
}


