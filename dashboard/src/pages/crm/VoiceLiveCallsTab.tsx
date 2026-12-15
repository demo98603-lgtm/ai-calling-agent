import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Clock,
  Eye,
  Mic,
  Phone,
  PhoneCall,
  PhoneForwarded,
  PhoneIncoming,
  PhoneOff,
  PhoneOutgoing,
  Radio,
  RefreshCw,
  Search,
  Volume2,
} from 'lucide-react';
import { TagBadgeList, useVoiceRolePermissions, type VoiceTagItem } from './VoiceTagManager';

export interface LiveVoiceCallItem {
  id: string;
  providerCallId?: string | null;
  provider: string;
  direction: 'inbound' | 'outbound';
  status: string;
  phoneNumber: string;
  customerName?: string | null;
  crmContactId?: string | null;
  assignedEmployeeId?: string | null;
  language: string;
  conversationStage: string;
  durationSeconds: number;
  summary?: string | null;
  outcome?: string | null;
  recordingUrl?: string | null;
  recordingConsent?: boolean;
  transferReason?: string | null;
  startedAt?: string | null;
  answeredAt?: string | null;
  endedAt?: string | null;
  createdAt: string;
  tags?: VoiceTagItem[];
  contactTags?: VoiceTagItem[];
}

interface VoiceLiveCallsTabProps {
  agentName?: string;
  onOpenCallDetails: (id: string) => void;
  onStatusMessage: (msg: string) => void;
  onLiveCountChange?: (count: number) => void;
}

const LIVE_STATUSES = ['queued', 'initiated', 'ringing', 'answered', 'in_progress', 'transferring'];

const STATUS_BADGE: Record<string, { label: string; bg: string; color: string; border: string }> = {
  queued: { label: 'Queued', bg: '#f1f5f9', color: '#475569', border: '#cbd5e1' },
  initiated: { label: 'Initiating', bg: '#eff6ff', color: '#1d4ed8', border: '#bfdbfe' },
  ringing: { label: 'Ringing', bg: '#fef3c7', color: '#b45309', border: '#fde68a' },
  answered: { label: 'Answered', bg: '#ecfdf5', color: '#047857', border: '#a7f3d0' },
  in_progress: { label: 'In Progress', bg: '#dcfce7', color: '#15803d', border: '#86efac' },
  transferring: { label: 'Transferring', bg: '#f3e8ff', color: '#7e22ce', border: '#d8b4fe' },
};

const formatDuration = (seconds: number): string => {
  const s = Math.max(0, Math.floor(seconds || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem.toString().padStart(2, '0')}`;
};

const formatTime = (iso?: string | null): string => {
  if (!iso) return 'N/A';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'N/A';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
};

export const VoiceLiveCallsTab: React.FC<VoiceLiveCallsTabProps> = ({
  agentName = 'Jainam AI',
  onOpenCallDetails,
  onStatusMessage,
  onLiveCountChange,
}) => {
  const { canWrite } = useVoiceRolePermissions();
  const [calls, setCalls] = useState<LiveVoiceCallItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [connectionState, setConnectionState] = useState<'live' | 'reconnecting' | 'error'>('live');
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [directionFilter, setDirectionFilter] = useState('all');
  const [languageFilter, setLanguageFilter] = useState('all');
  const [sortBy, setSortBy] = useState<'createdAt' | 'durationSeconds'>('createdAt');
  const [sortOrder, setSortOrder] = useState<'DESC' | 'ASC'>('DESC');
  const [endingId, setEndingId] = useState<string | null>(null);
  const [livekitStatus, setLivekitStatus] = useState<'connected' | 'not_configured' | 'unknown'>('unknown');
  const [, setTick] = useState(0);

  useEffect(() => {
    let active = true;
    fetch('/api/voice/health', { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!active || !d || !Array.isArray(d.providers)) return;
        const lk = d.providers.find((p: { provider?: string; ok?: boolean }) => p.provider === 'livekit');
        if (lk) setLivekitStatus(lk.ok ? 'connected' : 'not_configured');
      })
      .catch(() => {
        // non-blocking health fetch
      });
    return () => {
      active = false;
    };
  }, []);

  const inFlightRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchInput.trim()), 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const fetchLiveCalls = useCallback(
    async (manual = false) => {
      if (inFlightRef.current && !manual) return;
      if (manual && abortRef.current) {
        abortRef.current.abort();
      }
      const controller = new AbortController();
      abortRef.current = controller;
      inFlightRef.current = true;
      const seq = ++requestSeqRef.current;
      if (manual) setRefreshing(true);

      try {
        const params = new URLSearchParams({
          liveOnly: 'true',
          status: statusFilter,
          direction: directionFilter,
          language: languageFilter,
          sortBy,
          sortOrder,
          take: '100',
        });
        if (debouncedSearch) params.set('search', debouncedSearch);

        const res = await fetch(`/api/voice/calls?${params.toString()}`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (seq !== requestSeqRef.current) return;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (seq !== requestSeqRef.current) return;
        const raw: LiveVoiceCallItem[] = Array.isArray(data.items) ? data.items : [];
        // Deduplicate by unique call id
        const map = new Map<string, LiveVoiceCallItem>();
        for (const item of raw) {
          if (LIVE_STATUSES.includes(item.status)) {
            map.set(item.id, item);
          }
        }
        const nextCalls = Array.from(map.values());
        setCalls(nextCalls);
        if (
          statusFilter === 'all' &&
          directionFilter === 'all' &&
          languageFilter === 'all' &&
          !debouncedSearch
        ) {
          onLiveCountChange?.(nextCalls.length);
        }
        setConnectionState('live');
        setLastUpdated(new Date());
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setConnectionState((prev) => (prev === 'live' ? 'reconnecting' : 'error'));
        }
      } finally {
        inFlightRef.current = false;
        setLoading(false);
        setRefreshing(false);
      }
    },
    [statusFilter, directionFilter, languageFilter, sortBy, sortOrder, debouncedSearch],
  );

  useEffect(() => {
    void fetchLiveCalls(false);
    const interval = setInterval(() => {
      void fetchLiveCalls(false);
    }, 3000);
    return () => {
      clearInterval(interval);
      abortRef.current?.abort();
    };
  }, [fetchLiveCalls]);

  const counts = useMemo(() => {
    let ringing = 0;
    let connected = 0;
    let transferring = 0;
    for (const c of calls) {
      if (c.status === 'ringing' || c.status === 'initiated' || c.status === 'queued') ringing++;
      else if (c.status === 'answered' || c.status === 'in_progress') connected++;
      else if (c.status === 'transferring') transferring++;
    }
    return { active: calls.length, ringing, connected, transferring };
  }, [calls]);

  const handleEndCall = async (call: LiveVoiceCallItem) => {
    const confirmed = window.confirm(
      `End active call with ${call.customerName || call.phoneNumber}?`,
    );
    if (!confirmed) return;
    setEndingId(call.id);
    try {
      const res = await fetch(`/api/voice/calls/${call.id}/hangup`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-Requested-With': 'OpenWA-Dashboard' },
      });
      if (res.ok) {
        onStatusMessage('Call ended and moved to History.');
        void fetchLiveCalls(true);
      } else {
        const err = await res.json().catch(() => ({}));
        onStatusMessage(err.message || 'Failed to end call.');
      }
    } finally {
      setEndingId(null);
    }
  };

  const getLiveDuration = (c: LiveVoiceCallItem): number => {
    if ((c.status === 'answered' || c.status === 'in_progress') && c.answeredAt) {
      const diff = Math.floor((Date.now() - new Date(c.answeredAt).getTime()) / 1000);
      return Math.max(c.durationSeconds || 0, diff);
    }
    return c.durationSeconds || 0;
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Premium Live Calls Header */}
      <div
        style={{
          background: '#fff',
          border: '1px solid #e2e8f0',
          borderRadius: 12,
          padding: '16px 20px',
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          boxShadow: '0 1px 2px rgba(15,23,42,0.04)',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h2 style={{ margin: 0, fontSize: 20, color: '#0f172a', fontWeight: 700 }}>
              Live Call Monitoring
            </h2>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '3px 10px',
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 600,
                background:
                  connectionState === 'live'
                    ? '#ecfdf5'
                    : connectionState === 'reconnecting'
                      ? '#fef3c7'
                      : '#fef2f2',
                color:
                  connectionState === 'live'
                    ? '#047857'
                    : connectionState === 'reconnecting'
                      ? '#b45309'
                      : '#b91c1c',
                border: `1px solid ${
                  connectionState === 'live'
                    ? '#a7f3d0'
                    : connectionState === 'reconnecting'
                      ? '#fde68a'
                      : '#fecaca'
                }`,
              }}
            >
              <Activity size={13} />
              {connectionState === 'live'
                ? 'Live Sync (3s)'
                : connectionState === 'reconnecting'
                  ? 'Reconnecting...'
                  : 'Sync Error'}
            </span>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '3px 10px',
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 600,
                background: livekitStatus === 'connected' ? '#ecfdf5' : '#f8fafc',
                color: livekitStatus === 'connected' ? '#047857' : '#475569',
                border: `1px solid ${livekitStatus === 'connected' ? '#a7f3d0' : '#cbd5e1'}`,
              }}
            >
              <Radio size={12} />
              LiveKit: {livekitStatus === 'connected' ? 'Connected' : livekitStatus === 'not_configured' ? 'Not Configured' : 'Checking...'}
            </span>
          </div>
          <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>
            Last Updated: {lastUpdated ? lastUpdated.toLocaleTimeString() : 'Connecting...'}
          </div>
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <div style={{ padding: '6px 12px', borderRadius: 8, background: '#f8fafc', border: '1px solid #e2e8f0', fontSize: 13 }}>
            Active: <strong style={{ color: '#0f172a' }}>{counts.active}</strong>
          </div>
          <div style={{ padding: '6px 12px', borderRadius: 8, background: '#fffbeb', border: '1px solid #fde68a', fontSize: 13, color: '#b45309' }}>
            Ringing: <strong>{counts.ringing}</strong>
          </div>
          <div style={{ padding: '6px 12px', borderRadius: 8, background: '#ecfdf5', border: '1px solid #a7f3d0', fontSize: 13, color: '#047857' }}>
            Connected: <strong>{counts.connected}</strong>
          </div>
          <div style={{ padding: '6px 12px', borderRadius: 8, background: '#faf5ff', border: '1px solid #e9d5ff', fontSize: 13, color: '#7e22ce' }}>
            Transferring: <strong>{counts.transferring}</strong>
          </div>
          <button
            onClick={() => void fetchLiveCalls(true)}
            disabled={refreshing}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '8px 14px',
              borderRadius: 8,
              border: '1px solid #cbd5e1',
              background: '#fff',
              color: '#0f172a',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <RefreshCw size={14} />
            {refreshing ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* Filters Bar */}
      <div
        style={{
          background: '#fff',
          border: '1px solid #e2e8f0',
          borderRadius: 12,
          padding: 12,
          display: 'flex',
          flexWrap: 'wrap',
          gap: 10,
          alignItems: 'center',
        }}
      >
        <div style={{ position: 'relative', flex: '1 1 220px' }}>
          <Search size={15} style={{ position: 'absolute', left: 10, top: 10, color: '#94a3b8' }} />
          <input
            type="text"
            placeholder="Search customer name or phone..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            style={{
              width: '100%',
              padding: '8px 12px 8px 32px',
              borderRadius: 8,
              border: '1px solid #cbd5e1',
              fontSize: 13,
              boxSizing: 'border-box',
            }}
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
        >
          <option value="all">All Live Statuses</option>
          <option value="queued">Queued</option>
          <option value="initiated">Initiating</option>
          <option value="ringing">Ringing</option>
          <option value="answered">Answered</option>
          <option value="in_progress">In Progress</option>
          <option value="transferring">Transferring</option>
        </select>
        <select
          value={directionFilter}
          onChange={(e) => setDirectionFilter(e.target.value)}
          style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
        >
          <option value="all">All Directions</option>
          <option value="inbound">Inbound</option>
          <option value="outbound">Outbound</option>
        </select>
        <select
          value={languageFilter}
          onChange={(e) => setLanguageFilter(e.target.value)}
          style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
        >
          <option value="all">All Languages</option>
          <option value="gu">Gujarati</option>
          <option value="hi">Hindi</option>
          <option value="en">English</option>
          <option value="gu-en">Gujarati-English</option>
          <option value="hi-en">Hindi-English</option>
        </select>
        <select
          value={`${sortBy}:${sortOrder}`}
          onChange={(e) => {
            const [col, ord] = e.target.value.split(':') as ['createdAt' | 'durationSeconds', 'ASC' | 'DESC'];
            setSortBy(col);
            setSortOrder(ord);
          }}
          style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
        >
          <option value="createdAt:DESC">Newest First</option>
          <option value="createdAt:ASC">Oldest First</option>
          <option value="durationSeconds:DESC">Longest Duration</option>
          <option value="durationSeconds:ASC">Shortest Duration</option>
        </select>
      </div>

      {/* Live Calls Table */}
      <div
        style={{
          background: '#fff',
          border: '1px solid #e2e8f0',
          borderRadius: 12,
          overflowX: 'auto',
          boxShadow: '0 1px 2px rgba(15,23,42,0.04)',
        }}
      >
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr style={{ background: '#f8fafc', textAlign: 'left', color: '#475569', borderBottom: '1px solid #e2e8f0' }}>
              <th style={{ padding: '12px 14px', fontWeight: 600 }}>Customer Name</th>
              <th style={{ padding: '12px 14px', fontWeight: 600 }}>Phone Number</th>
              <th style={{ padding: '12px 14px', fontWeight: 600 }}>Direction</th>
              <th style={{ padding: '12px 14px', fontWeight: 600 }}>Language</th>
              <th style={{ padding: '12px 14px', fontWeight: 600 }}>Stage</th>
              <th style={{ padding: '12px 14px', fontWeight: 600 }}>Call Status</th>
              <th style={{ padding: '12px 14px', fontWeight: 600 }}>AI / Handover</th>
              <th style={{ padding: '12px 14px', fontWeight: 600 }}>Recording</th>
              <th style={{ padding: '12px 14px', fontWeight: 600 }}>Duration</th>
              <th style={{ padding: '12px 14px', fontWeight: 600 }}>AI Agent</th>
              <th style={{ padding: '12px 14px', fontWeight: 600 }}>Started At</th>
              <th style={{ padding: '12px 14px', fontWeight: 600 }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={12} style={{ padding: 28, textAlign: 'center', color: '#64748b' }}>
                  Loading live calls...
                </td>
              </tr>
            ) : calls.length === 0 ? (
              <tr>
                <td colSpan={12} style={{ padding: 36, textAlign: 'center', color: '#64748b' }}>
                  <Phone size={28} style={{ opacity: 0.4, marginBottom: 8 }} />
                  <div style={{ fontWeight: 600, color: '#334155' }}>No active calls right now</div>
                  <div style={{ fontSize: 12, marginTop: 4 }}>
                    New inbound or outbound AI calls will appear here automatically.
                  </div>
                </td>
              </tr>
            ) : (
              calls.map((c) => {
                const badge = STATUS_BADGE[c.status] || {
                  label: c.status,
                  bg: '#f1f5f9',
                  color: '#475569',
                  border: '#cbd5e1',
                };
                return (
                  <tr key={c.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={{ padding: '12px 14px', fontWeight: 600, color: '#0f172a' }}>
                      <div>{c.customerName || 'Unknown Caller'}</div>
                      {((c.tags && c.tags.length > 0) || (c.contactTags && c.contactTags.length > 0)) && (
                        <div style={{ marginTop: 4 }}>
                          <TagBadgeList tags={c.tags} contactTags={c.contactTags} maxVisible={2} />
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '12px 14px', color: '#334155', fontFamily: 'monospace' }}>
                      {c.phoneNumber}
                    </td>
                    <td style={{ padding: '12px 14px' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, textTransform: 'capitalize' }}>
                        {c.direction === 'inbound' ? (
                          <PhoneIncoming size={14} color="#0284c7" />
                        ) : (
                          <PhoneOutgoing size={14} color="#2563eb" />
                        )}
                        {c.direction}
                      </span>
                    </td>
                    <td style={{ padding: '12px 14px', textTransform: 'uppercase', fontSize: 12, fontWeight: 600 }}>
                      {c.language || 'N/A'}
                    </td>
                    <td style={{ padding: '12px 14px', textTransform: 'capitalize', color: '#334155' }}>
                      {(c.conversationStage || 'greeting').replace(/_/g, ' ')}
                    </td>
                    <td style={{ padding: '12px 14px' }}>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '3px 10px',
                          borderRadius: 999,
                          fontSize: 12,
                          fontWeight: 600,
                          background: badge.bg,
                          color: badge.color,
                          border: `1px solid ${badge.border}`,
                        }}
                      >
                        {c.status === 'transferring' ? <PhoneForwarded size={12} /> : <PhoneCall size={12} />}
                        {badge.label}
                      </span>
                    </td>
                    <td style={{ padding: '12px 14px', fontSize: 12 }}>
                      {c.status === 'transferring' || c.status === 'transferred' ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#7e22ce', fontWeight: 600 }}>
                          <PhoneForwarded size={12} />
                          {c.status === 'transferring' ? 'Human Handover' : 'Transferred'}
                        </span>
                      ) : c.status === 'in_progress' ? (
                        c.conversationStage === 'greeting' || c.conversationStage === 'recommendation' ? (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#0369a1', fontWeight: 600 }}>
                            <Volume2 size={12} />
                            AI Speaking
                          </span>
                        ) : (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#047857', fontWeight: 600 }}>
                            <Mic size={12} />
                            AI Listening
                          </span>
                        )
                      ) : (
                        <span style={{ color: '#64748b' }}>Connecting</span>
                      )}
                    </td>
                    <td style={{ padding: '12px 14px', fontSize: 12, color: '#475569' }}>
                      {c.recordingUrl ? 'Recorded' : c.recordingConsent ? 'Active' : 'Off'}
                    </td>
                    <td style={{ padding: '12px 14px', fontFamily: 'monospace', color: '#0f172a' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Clock size={13} color="#64748b" />
                        {formatDuration(getLiveDuration(c))}
                      </span>
                    </td>
                    <td style={{ padding: '12px 14px', color: '#334155' }}>{agentName}</td>
                    <td style={{ padding: '12px 14px', color: '#64748b', fontSize: 12 }}>
                      {formatTime(c.startedAt || c.createdAt)}
                    </td>
                    <td style={{ padding: '12px 14px' }}>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          onClick={() => onOpenCallDetails(c.id)}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '5px 10px',
                            borderRadius: 6,
                            border: '1px solid #cbd5e1',
                            background: '#fff',
                            color: '#0f172a',
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          <Eye size={13} />
                          Details
                        </button>
                        {canWrite && (
                          <button
                            onClick={() => void handleEndCall(c)}
                            disabled={endingId === c.id}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '5px 10px',
                              borderRadius: 6,
                              border: '1px solid #fecaca',
                              background: '#fef2f2',
                              color: '#b91c1c',
                              fontSize: 12,
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            <PhoneOff size={13} />
                            {endingId === c.id ? 'Ending...' : 'End'}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
