import React, { useContext, useState } from 'react';
import { Plus, Tag, X } from 'lucide-react';
import { RoleContext } from '../../hooks/useRole';

export function useVoiceRolePermissions(): {
  role: 'admin' | 'operator' | 'viewer' | null;
  canWrite: boolean;
  isAdmin: boolean;
  isViewer: boolean;
} {
  const ctx = useContext(RoleContext);
  if (!ctx || !ctx.role) {
    return { role: null, canWrite: false, isAdmin: false, isViewer: false };
  }
  return {
    role: ctx.role,
    canWrite: Boolean(ctx.canWrite && (ctx.role === 'admin' || ctx.role === 'operator')),
    isAdmin: Boolean(ctx.isAdmin && ctx.role === 'admin'),
    isViewer: ctx.role === 'viewer',
  };
}

export interface VoiceTagItem {
  id: string;
  name: string;
  slug: string;
  color: string;
}

const PRESET_COLORS = ['#2563eb', '#059669', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#be185d'];

export const TagBadgeList: React.FC<{
  tags?: VoiceTagItem[];
  contactTags?: VoiceTagItem[];
  maxVisible?: number;
  onRemove?: (tagId: string) => void;
}> = ({ tags = [], contactTags = [], maxVisible = 3, onRemove }) => {
  const [expanded, setExpanded] = useState(false);
  const mergedMap = new Map<string, VoiceTagItem & { source: 'record' | 'contact' }>();
  for (const t of tags) {
    if (t?.id) mergedMap.set(t.id, { ...t, source: 'record' });
  }
  for (const t of contactTags) {
    if (t?.id && !mergedMap.has(t.id)) mergedMap.set(t.id, { ...t, source: 'contact' });
  }
  const all = Array.from(mergedMap.values());
  if (all.length === 0) {
    return <span style={{ fontSize: 11, color: '#94a3b8' }}>—</span>;
  }

  const visible = expanded ? all : all.slice(0, maxVisible);
  const hiddenCount = Math.max(0, all.length - visible.length);

  return (
    <div style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
      {visible.map((t) => {
        const hex = /^#[0-9a-fA-F]{6}$/.test(t.color || '') ? t.color : '#2563eb';
        return (
          <span
            key={t.id}
            title={`${t.name}${t.source === 'contact' ? ' (CRM Contact Tag)' : ''}`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '2px 7px',
              borderRadius: 999,
              fontSize: 11,
              fontWeight: 600,
              color: '#0f172a',
              background: `${hex}1a`,
              border: `1px solid ${hex}55`,
              maxWidth: 130,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: hex,
                flexShrink: 0,
              }}
            />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{t.name}</span>
            {onRemove && (
              <button
                type="button"
                aria-label={`Remove tag ${t.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove(t.id);
                }}
                style={{
                  border: 'none',
                  background: 'transparent',
                  padding: 0,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  color: '#475569',
                }}
              >
                <X size={11} />
              </button>
            )}
          </span>
        );
      })}
      {hiddenCount > 0 && (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          title={all.slice(maxVisible).map((t) => t.name).join(', ')}
          style={{
            padding: '2px 6px',
            borderRadius: 999,
            border: '1px solid #cbd5e1',
            background: '#f8fafc',
            fontSize: 11,
            fontWeight: 600,
            color: '#475569',
            cursor: 'pointer',
          }}
        >
          +{hiddenCount}
        </button>
      )}
    </div>
  );
};

export const TagFilterBar: React.FC<{
  availableTags: VoiceTagItem[];
  selectedTagIds: string[];
  matchMode: 'any' | 'all';
  onChangeTags: (ids: string[]) => void;
  onChangeMatchMode: (mode: 'any' | 'all') => void;
}> = ({ availableTags, selectedTagIds, matchMode, onChangeTags, onChangeMatchMode }) => {
  if (availableTags.length === 0) return null;

  const toggleTag = (id: string) => {
    if (selectedTagIds.includes(id)) {
      onChangeTags(selectedTagIds.filter((x) => x !== id));
    } else {
      onChangeTags([...selectedTagIds, id]);
    }
  };

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', width: '100%' }}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, color: '#475569', fontWeight: 600 }}>
        <Tag size={12} /> Tags:
      </span>
      {availableTags.map((t) => {
        const active = selectedTagIds.includes(t.id);
        const hex = /^#[0-9a-fA-F]{6}$/.test(t.color || '') ? t.color : '#2563eb';
        return (
          <button
            key={t.id}
            type="button"
            onClick={() => toggleTag(t.id)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '3px 8px',
              borderRadius: 999,
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
              border: `1px solid ${active ? hex : '#cbd5e1'}`,
              background: active ? `${hex}22` : '#fff',
              color: active ? '#0f172a' : '#475569',
            }}
          >
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: hex }} />
            {t.name}
          </button>
        );
      })}
      {selectedTagIds.length > 1 && (
        <select
          aria-label="Tag match mode"
          value={matchMode}
          onChange={(e) => onChangeMatchMode(e.target.value === 'all' ? 'all' : 'any')}
          style={{ padding: '3px 8px', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 11, background: '#f8fafc' }}
        >
          <option value="any">Match: Any selected tag (OR)</option>
          <option value="all">Match: All selected tags (AND)</option>
        </select>
      )}
    </div>
  );
};

export const RecordTagEditor: React.FC<{
  title: string;
  endpointBase: string;
  tags: VoiceTagItem[];
  availableTags: VoiceTagItem[];
  onUpdated: (nextTags: VoiceTagItem[], createdNew?: boolean) => void;
  onNotify?: (msg: string) => void;
  readOnly?: boolean;
}> = ({ title, endpointBase, tags, availableTags, onUpdated, onNotify, readOnly = false }) => {
  const { canWrite } = useVoiceRolePermissions();
  const effectiveReadOnly = Boolean(readOnly || !canWrite);
  const [selectedExistingId, setSelectedExistingId] = useState('');
  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState(PRESET_COLORS[0]);
  const [busy, setBusy] = useState(false);

  const assignedSet = new Set(tags.map((t) => t.id));
  const unassigned = availableTags.filter((t) => !assignedSet.has(t.id));

  const assignTag = async (payload: { tagId?: string; name?: string; color?: string }, isNew = false) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch(endpointBase, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenWA-Dashboard' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onNotify?.(data.message || 'Failed to add tag.');
        return;
      }
      onUpdated(Array.isArray(data) ? data : tags, isNew);
      if (isNew) setNewName('');
      else setSelectedExistingId('');
      onNotify?.('Tag added.');
    } catch {
      onNotify?.('Failed to add tag.');
    } finally {
      setBusy(false);
    }
  };

  const removeTag = async (tagId: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch(`${endpointBase}/${encodeURIComponent(tagId)}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'X-Requested-With': 'OpenWA-Dashboard' },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onNotify?.(data.message || 'Failed to remove tag.');
        return;
      }
      onUpdated(Array.isArray(data) ? data : tags.filter((t) => t.id !== tagId), false);
      onNotify?.('Tag removed.');
    } catch {
      onNotify?.('Failed to remove tag.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>{title}</div>
      <TagBadgeList
        tags={tags}
        maxVisible={20}
        onRemove={effectiveReadOnly ? undefined : (tid) => void removeTag(tid)}
      />
      {!effectiveReadOnly && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginTop: 2 }}>
        {unassigned.length > 0 && (
          <select
            aria-label={`Assign existing tag to ${title}`}
            value={selectedExistingId}
            disabled={busy}
            onChange={(e) => {
              const id = e.target.value;
              setSelectedExistingId(id);
              if (id) void assignTag({ tagId: id }, false);
            }}
            style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 12 }}
          >
            <option value="">+ Assign tag...</option>
            {unassigned.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        )}
        <input
          type="text"
          value={newName}
          disabled={busy}
          maxLength={40}
          placeholder="New tag name..."
          onChange={(e) => setNewName(e.target.value)}
          style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 12, width: 130 }}
        />
        <input
          type="color"
          aria-label="Tag color"
          value={newColor}
          disabled={busy}
          onChange={(e) => setNewColor(e.target.value)}
          style={{ width: 26, height: 26, border: 'none', padding: 0, background: 'transparent', cursor: 'pointer' }}
        />
        <button
          type="button"
          disabled={busy || !newName.trim()}
          onClick={() => void assignTag({ name: newName.trim(), color: newColor }, true)}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '4px 9px',
            borderRadius: 6,
            border: '1px solid #2563eb',
            background: '#eff6ff',
            color: '#1d4ed8',
            fontSize: 12,
            fontWeight: 600,
            cursor: busy || !newName.trim() ? 'not-allowed' : 'pointer',
          }}
        >
          <Plus size={12} /> Add
        </button>
      </div>
      )}
    </div>
  );
};
