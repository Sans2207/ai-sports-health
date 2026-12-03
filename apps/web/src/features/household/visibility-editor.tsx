'use client';

/**
 * 家庭组与数据可见性（总纲 §6 模板 B/D）
 *
 * 成员行 + 5 模块 × 3 档真实编辑（PUT /api/household 写 profile.visibility）+ 邀请码。
 * 「重置邀请码」服务端始终 501（.env 才能改），这里如实显示为不可用，不做假按钮。
 */

import * as React from 'react';
import { UserPlus } from 'lucide-react';
import { VISIBILITY_LABELS, VISIBILITY_MODULES, VISIBILITY_MODULE_LABELS, VISIBILITY_SCOPES } from '@ash/core/domain/index';
import type { VisibilityModule, VisibilityScope } from '@ash/core/domain/index';
import {
  Badge,
  Button,
  toast,
} from '@ash/ui';
import { fetchJson, newIdempotencyKey } from '@/lib/utils';
import {
  SELECT_CLASS,
  SettingsControlRow,
  SettingsGroup,
  SettingsStaticRow,
} from '@/features/settings/setting-list';

export interface MemberView {
  id: number;
  name: string;
  email: string;
  isMe: boolean;
}

export interface VisibilityEditorProps {
  members: MemberView[];
  initialVisibility: Record<VisibilityModule, VisibilityScope>;
}

interface InviteState {
  configured: boolean;
  code: string | null;
  memberCount: number;
  requiresInviteCode: boolean;
  joinSteps: string[];
}

export function VisibilityEditor({ members, initialVisibility }: VisibilityEditorProps) {
  const [visibility, setVisibility] =
    React.useState<Record<VisibilityModule, VisibilityScope>>(initialVisibility);
  const [busy, setBusy] = React.useState(false);
  const [invite, setInvite] = React.useState<InviteState | null>(null);

  React.useEffect(() => {
    void (async () => {
      const result = await fetchJson<{ data: InviteState }>('/api/household/invite');
      if ('error' in result) return;
      setInvite(result.data);
    })();
  }, []);

  async function save() {
    setBusy(true);
    const result = await fetchJson<{ data: { message: string } }>('/api/household', {
      method: 'PUT',
      headers: { 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify({ visibility }),
    });
    setBusy(false);
    if ('error' in result) {
      toast.error(result.error.message);
      return;
    }
    toast.success(result.data.message);
  }

  return (
    <div className="space-y-3 lg:space-y-4">
      <SettingsGroup title="数据可见性">
        {VISIBILITY_MODULES.map((module) => (
          <SettingsControlRow key={module} label={VISIBILITY_MODULE_LABELS[module]}>
            <select
              aria-label={VISIBILITY_MODULE_LABELS[module]}
              value={visibility[module]}
              onChange={(event) =>
                setVisibility((prev) => ({
                  ...prev,
                  [module]: event.target.value as VisibilityScope,
                }))
              }
              className={SELECT_CLASS}
            >
              {VISIBILITY_SCOPES.map((scope) => (
                <option key={scope} value={scope}>
                  {VISIBILITY_LABELS[scope]}
                </option>
              ))}
            </select>
          </SettingsControlRow>
        ))}
      </SettingsGroup>

      <Button block onClick={() => void save()} disabled={busy}>
        保存
      </Button>

      <SettingsGroup title={`成员 · ${members.length}`}>
        {members.map((member) => (
          <SettingsStaticRow
            key={member.id}
            label={
              <span className="flex items-center gap-2">
                {member.name}
                {member.isMe ? <Badge tone="accent">我</Badge> : null}
              </span>
            }
            value={member.email || `#${member.id}`}
          />
        ))}
      </SettingsGroup>

      <SettingsGroup title="邀请">
        <SettingsStaticRow icon={UserPlus} label="邀请码" value={invite?.code ?? '未设置'} />
        <SettingsStaticRow label="加入方式" value="同网址注册" />
        <SettingsStaticRow label="重置邀请码" value="暂不可用" />
      </SettingsGroup>
    </div>
  );
}