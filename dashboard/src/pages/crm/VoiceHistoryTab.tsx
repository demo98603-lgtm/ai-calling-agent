import React, { useCallback, useEffect, useState } from 'react';
import {
  Download,
  Eye,
  PhoneIncoming,
  PhoneOutgoing,
  RefreshCw,
  Search,
  XCircle,
} from 'lucide-react';
import { TagBadgeList, TagFilterBar, useVoiceRolePermissions, type VoiceTagItem } from './VoiceTagManager';

interface HistoryCallItem {
  id: string;
  provider: string;
  direction: 'inbound' | 'outbound';
  status: string;
  phoneNumber: string;
  customerName?: string | null;
  crmContactId?: string | null;
  language: string;
  conversationStage: string;
  durationSeconds: number;
  outcome?: string | null;
  archivedAt?: string | null;
  createdAt: string;
  tags?: VoiceTagItem[];
  contactTags?: VoiceTagItem[];
}

interface HistoryStats {
  totalCalls: number;
  answeredCalls: number;
  missedCalls: number;
  failedCalls: number;
  avgDurationSeconds: number;
}

interface VoiceHistoryTabProps {
  agentName?: string;
  availableTags?: VoiceTagItem[];
  onOpenCallDetails: (id: string) => void;
}

const STATUS_STYLE: Record<string, { bg: string; color: string; border: string }> = {
  completed: { bg: '#ecfdf5', color: '#047857', border: '#a7f3d0' },
  answered: { bg: '#ecfdf5', color: '#047857', border: '#a7f3d0' },
  in_progress: { bg: '#dcfce7', color: '#15803d', border: '#86efac' },
  transferred: { bg: '#f3e8ff', color: '#7e22ce', border: '#d8b4fe' },
  missed: { bg: '#fef3c7', color: '#b45309', border: '#fde68a' },
  no_answer: { bg: '#fef3c7', color: '#b45309', border: '#fde68a' },
  busy: { bg: '#fef3c7', color: '#b45309', border: '#fde68a' },
  failed: { bg: '#fef2f2', color: '#b91c1c', border: '#fecaca' },
};

const formatDuration = (seconds: number): string => {
  const s = Math.max(0, Math.floor(seconds || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem.toString().padStart(2, '0')}`;
};

export const VoiceHistoryTab: React.FC<VoiceHistoryTabProps> = ({
  agentName = 'Jainam AI',
  availableTags = [],
  onOpenCallDetails,
}) => {
  const { canWrite } = useVoiceRolePermissions();
  const [items, setItems] = useState<HistoryCallItem[]>([]);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState<HistoryStats>({
    totalCalls: 0,
    answeredCalls: 0,
    missedCalls: 0,
    failedCalls: 0,
    avgDurationSeconds: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [directionFilter, setDirectionFilter] = useState('all');
  const [languageFilter, setLanguageFilter] = useState('all');
  const [durationFilter, setDurationFilter] = useState('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [sortBy, setSortBy] = useState<'createdAt' | 'durationSeconds'>('createdAt');
  const [sortOrder, setSortOrder] = useState<'DESC' | 'ASC'>('DESC');
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [tagMatchMode, setTagMatchMode] = useState<'any' | 'all'>('any');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [archivingId, setArchivingId] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(0);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const buildQueryParams = useCallback(
    (forExport = false) => {
      const p = new URLSearchParams({
        status: statusFilter,
        direction: directionFilter,
        language: languageFilter,
        durationFilter,
        sortBy,
        sortOrder,
      });
      if (debouncedSearch) p.set('search', debouncedSearch);
      if (startDate) p.set('startDate', startDate);
      if (endDate) p.set('endDate', endDate);
      if (selectedTagIds.length > 0) {
        p.set('tagIds', selectedTagIds.join(','));
        p.set('tagMatch', tagMatchMode);
      }
      if (includeArchived) {
        p.set('includeArchived', 'true');
      }
      if (!forExport) {
        p.set('includeStats', 'true');
        p.set('take', String(pageSize));
        p.set('skip', String(page * pageSize));
      }
      return p;
    },
    [
      statusFilter,
      directionFilter,
      languageFilter,
      durationFilter,
      sortBy,
      sortOrder,
      debouncedSearch,
      startDate,
      endDate,
      selectedTagIds,
      tagMatchMode,
      includeArchived,
      pageSize,
      page,
    ],
  );

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/voice/calls?${buildQueryParams(false).toString()}`, { credentials: 'include' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setItems(Array.isArray(data.items) ? data.items : []);
      setTotal(typeof data.total === 'number' ? data.total : 0);
      if (data.stats) setStats(data.stats);
    } catch (err) {
      setError((err as Error).message || 'Failed to load call history');
    } finally {
      setLoading(false);
    }
  }, [buildQueryParams]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const handleArchiveToggle = async (c: HistoryCallItem) => {
    if (archivingId) return;
    const isArchived = Boolean(c.archivedAt);
    const msg = isArchived
      ? `Restore archived call with ${c.customerName || c.phoneNumber}?`
      : `Archive call with ${c.customerName || c.phoneNumber}? (Reversible: transcript & CRM data are preserved and can be restored anytime.)`;
    if (!window.confirm(msg)) return;
    setArchivingId(c.id);
    setError(null);
    try {
      const action = isArchived ? 'restore' : 'archive';
      const res = await fetch(`/api/voice/calls/${c.id}/${action}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-Requested-With': 'OpenWA-Dashboard' },
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || `Failed to ${action} call`);
      }
      await loadHistory();
    } catch (err) {
      setError((err as Error).message || 'Archive operation failed');
    } finally {
      setArchivingId(null);
    }
  };

  const clearFilters = () => {
    setSearchInput('');
    setDebouncedSearch('');
    setStatusFilter('all');
    setDirectionFilter('all');
    setLanguageFilter('all');
    setDurationFilter('all');
    setStartDate('');
    setEndDate('');
    setSortBy('createdAt');
    setSortOrder('DESC');
    setSelectedTagIds([]);
    setTagMatchMode('any');
    setPage(0);
  };

  const handleExportCsv = async () => {
    const url = `/api/voice/calls/export?${buildQueryParams(true).toString()}`;
    try {
      const res = await fetch(url, { credentials: 'include', headers: { 'X-Requested-With': 'OpenWA-Dashboard' } });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || `CSV export failed (${res.status})`);
      }
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('text/csv')) throw new Error('Server did not return a CSV file.');
      const blob = await res.blob();
      const disposition = res.headers.get('content-disposition') || '';
      const match = disposition.match(/filename="?([^";]+)"?/i);
      const filename = match?.[1] || `call-history-${new Date().toISOString().slice(0, 10)}.csv`;
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (err) {
      setError((err as Error).message || 'Failed to download call history CSV.');
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Header & KPIs */}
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
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: 20, color: '#0f172a', fontWeight: 700 }}>Call History</h2>
          <div style={{ fontSize: 13, color: '#64748b', marginTop: 2 }}>
            Review and manage all inbound and outbound AI calls.
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            onClick={() => void loadHistory()}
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
            Refresh
          </button>
          <button
            onClick={handleExportCsv}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '8px 14px',
              borderRadius: 8,
              border: 'none',
              background: '#2563eb',
              color: '#fff',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <Download size={14} />
            Export CSV
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: 14 }}>
          <div style={{ fontSize: 12, color: '#64748b' }}>Total Calls</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: '#0f172a', marginTop: 4 }}>{stats.totalCalls}</div>
        </div>
        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: 14 }}>
          <div style={{ fontSize: 12, color: '#64748b' }}>Answered Calls</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: '#047857', marginTop: 4 }}>{stats.answeredCalls}</div>
        </div>
        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: 14 }}>
          <div style={{ fontSize: 12, color: '#64748b' }}>Missed Calls</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: '#b45309', marginTop: 4 }}>{stats.missedCalls}</div>
        </div>
        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: 14 }}>
          <div style={{ fontSize: 12, color: '#64748b' }}>Failed Calls</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: '#b91c1c', marginTop: 4 }}>{stats.failedCalls}</div>
        </div>
        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: 14 }}>
          <div style={{ fontSize: 12, color: '#64748b' }}>Avg Answered Duration</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: '#1d4ed8', marginTop: 4 }}>
            {formatDuration(stats.avgDurationSeconds)}
          </div>
        </div>
      </div>

      {/* Filters */}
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
        <div style={{ position: 'relative', flex: '1 1 200px' }}>
          <Search size={15} style={{ position: 'absolute', left: 10, top: 10, color: '#94a3b8' }} />
          <input
            type="text"
            placeholder="Search name or phone..."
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
        <input
          type="date"
          value={startDate}
          onChange={(e) => {
            setStartDate(e.target.value);
            setPage(0);
          }}
          style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
        />
        <input
          type="date"
          value={endDate}
          onChange={(e) => {
            setEndDate(e.target.value);
            setPage(0);
          }}
          style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
        />
        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(0);
          }}
          style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
        >
          <option value="all">All Statuses</option>
          <option value="completed">Completed</option>
          <option value="answered">Answered</option>
          <option value="missed">Missed</option>
          <option value="failed">Failed</option>
          <option value="transferred">Transferred</option>
        </select>
        <select
          value={directionFilter}
          onChange={(e) => {
            setDirectionFilter(e.target.value);
            setPage(0);
          }}
          style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
        >
          <option value="all">All Directions</option>
          <option value="inbound">Inbound</option>
          <option value="outbound">Outbound</option>
        </select>
        <select
          value={languageFilter}
          onChange={(e) => {
            setLanguageFilter(e.target.value);
            setPage(0);
          }}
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
          value={durationFilter}
          onChange={(e) => {
            setDurationFilter(e.target.value);
            setPage(0);
          }}
          style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
        >
          <option value="all">All Durations</option>
          <option value="short">Under 1 min</option>
          <option value="medium">1 – 3 min</option>
          <option value="long">Above 3 min</option>
        </select>
        <select
          value={`${sortBy}:${sortOrder}`}
          onChange={(e) => {
            const [col, ord] = e.target.value.split(':') as ['createdAt' | 'durationSeconds', 'ASC' | 'DESC'];
            setSortBy(col);
            setSortOrder(ord);
            setPage(0);
          }}
          style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
        >
          <option value="createdAt:DESC">Newest First</option>
          <option value="createdAt:ASC">Oldest First</option>
          <option value="durationSeconds:DESC">Longest First</option>
          <option value="durationSeconds:ASC">Shortest First</option>
        </select>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: '#334155', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={includeArchived}
            onChange={(e) => {
              setIncludeArchived(e.target.checked);
              setPage(0);
            }}
          />
          Show Archived
        </label>
        <button
          onClick={clearFilters}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '8px 10px',
            borderRadius: 8,
            border: '1px solid #e2e8f0',
            background: '#f8fafc',
            color: '#475569',
            fontSize: 12,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          <XCircle size={13} />
          Clear
        </button>
        <TagFilterBar
          availableTags={availableTags}
          selectedTagIds={selectedTagIds}
          matchMode={tagMatchMode}
          onChangeTags={(ids) => {
            setSelectedTagIds(ids);
            setPage(0);
          }}
          onChangeMatchMode={(m) => {
            setTagMatchMode(m);
            setPage(0);
          }}
        />
      </div>

      {/* Table */}
      <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, overflowX: 'auto' }}>
        {error ? (
          <div style={{ padding: 28, textAlign: 'center', color: '#b91c1c' }}>
            <div>Error loading history: {error}</div>
            <button
              onClick={() => void loadHistory()}
              style={{ marginTop: 10, padding: '6px 14px', borderRadius: 6, border: '1px solid #cbd5e1', cursor: 'pointer' }}
            >
              Retry
            </button>
          </div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ background: '#f8fafc', textAlign: 'left', color: '#475569', borderBottom: '1px solid #e2e8f0' }}>
                <th style={{ padding: '12px 14px', fontWeight: 600 }}>Customer</th>
                <th style={{ padding: '12px 14px', fontWeight: 600 }}>Phone</th>
                <th style={{ padding: '12px 14px', fontWeight: 600 }}>Direction</th>
                <th style={{ padding: '12px 14px', fontWeight: 600 }}>Call Status</th>
                <th style={{ padding: '12px 14px', fontWeight: 600 }}>Language</th>
                <th style={{ padding: '12px 14px', fontWeight: 600 }}>Duration</th>
                <th style={{ padding: '12px 14px', fontWeight: 600 }}>Tags</th>
                <th style={{ padding: '12px 14px', fontWeight: 600 }}>AI Agent</th>
                <th style={{ padding: '12px 14px', fontWeight: 600 }}>Call Date</th>
                <th style={{ padding: '12px 14px', fontWeight: 600 }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={10} style={{ padding: 28, textAlign: 'center', color: '#64748b' }}>
                    Loading call history...
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={10} style={{ padding: 36, textAlign: 'center', color: '#64748b' }}>
                    No calls match your current filters.
                  </td>
                </tr>
              ) : (
                items.map((c) => {
                  const st = STATUS_STYLE[c.status] || { bg: '#f1f5f9', color: '#475569', border: '#cbd5e1' };
                  return (
                    <tr key={c.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '12px 14px', fontWeight: 600, color: '#0f172a' }}>
                        {c.customerName || 'Unknown Caller'}
                      </td>
                      <td style={{ padding: '12px 14px', fontFamily: 'monospace', color: '#334155' }}>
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
                      <td style={{ padding: '12px 14px' }}>
                        <span
                          style={{
                            padding: '3px 10px',
                            borderRadius: 999,
                            fontSize: 12,
                            fontWeight: 600,
                            background: st.bg,
                            color: st.color,
                            border: `1px solid ${st.border}`,
                            textTransform: 'capitalize',
                          }}
                        >
                          {c.status.replace(/_/g, ' ')}
                        </span>
                        {c.archivedAt && (
                          <span style={{ marginLeft: 6, padding: '2px 6px', borderRadius: 999, fontSize: 10, fontWeight: 600, background: '#fef3c7', color: '#92400e' }}>
                            Archived
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '12px 14px', textTransform: 'uppercase', fontSize: 12, fontWeight: 600 }}>
                        {c.language || 'N/A'}
                      </td>
                      <td style={{ padding: '12px 14px', fontFamily: 'monospace' }}>
                        {formatDuration(c.durationSeconds)}
                      </td>
                      <td style={{ padding: '12px 14px' }}>
                        <TagBadgeList tags={c.tags} contactTags={c.contactTags} maxVisible={2} />
                      </td>
                      <td style={{ padding: '12px 14px', color: '#334155' }}>{agentName}</td>
                      <td style={{ padding: '12px 14px', color: '#64748b', fontSize: 12 }}>
                        {c.createdAt ? new Date(c.createdAt).toLocaleString() : 'N/A'}
                      </td>
                      <td style={{ padding: '12px 14px' }}>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            onClick={() => onOpenCallDetails(c.id)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 5,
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
                            View Details
                          </button>
                          {canWrite && (
                            <button
                              type="button"
                              disabled={archivingId === c.id}
                              onClick={() => void handleArchiveToggle(c)}
                              style={{
                                padding: '5px 10px',
                                borderRadius: 6,
                                border: c.archivedAt ? '1px solid #bbf7d0' : '1px solid #fde68a',
                                background: c.archivedAt ? '#f0fdf4' : '#fffbeb',
                                color: c.archivedAt ? '#166534' : '#92400e',
                                fontSize: 12,
                                fontWeight: 600,
                                cursor: 'pointer',
                              }}
                            >
                              {archivingId === c.id ? '...' : c.archivedAt ? 'Restore' : 'Archive'}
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
        )}
      </div>

      {/* Pagination */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, fontSize: 13, color: '#475569' }}>
        <div>
          Showing <strong>{items.length}</strong> of <strong>{total}</strong> matching records
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setPage(0);
            }}
            style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 12 }}
          >
            <option value={10}>10 / page</option>
            <option value={25}>25 / page</option>
            <option value={50}>50 / page</option>
            <option value={100}>100 / page</option>
          </select>
          <button
            disabled={page === 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            style={{ padding: '6px 12px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', cursor: page === 0 ? 'not-allowed' : 'pointer' }}
          >
            Prev
          </button>
          <span>
            Page {page + 1} of {totalPages}
          </span>
          <button
            disabled={page + 1 >= totalPages}
            onClick={() => setPage((p) => p + 1)}
            style={{ padding: '6px 12px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', cursor: page + 1 >= totalPages ? 'not-allowed' : 'pointer' }}
          >
            Next
          </button>
        </div>
      </div>
    </div>
  );
};
