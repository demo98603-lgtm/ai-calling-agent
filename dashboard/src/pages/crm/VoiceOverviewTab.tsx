import React, { useEffect, useState } from 'react';
import {
  Activity,
  BarChart3,
  Calendar,
  CheckCircle2,
  Clock,
  PhoneCall,
  PhoneIncoming,
  PhoneMissed,
  PhoneOff,
  PhoneOutgoing,
  RefreshCw,
  TrendingUp,
  Users,
  XCircle,
} from 'lucide-react';
import { TagBadgeList, TagFilterBar, type VoiceTagItem } from './VoiceTagManager';

interface ProviderHealth {
  ok: boolean;
  provider: string;
  details?: string;
}

interface SttHealthStatus {
  sttProvider: 'twilio_gather' | 'sarvam_saaras';
  sarvamSttEnabled: boolean;
  sarvamSttConfigured: boolean;
  activeForCalls: boolean;
  model: string;
  estimatedAudioMinutesUsed: number;
  maxAudioMinutes: number;
  limitReached: boolean;
  blockedReason: string | null;
  usageDisclaimer?: string;
}

interface OverviewData {
  totalCalls: number;
  totalChangePct: number | null;
  inboundCalls: number;
  outboundCalls: number;
  answeredCalls: number;
  missedCalls: number;
  failedCalls: number;
  completedCalls: number;
  transferredCalls: number;
  avgDurationSeconds: number;
  qualifiedLeads: number;
  bookingsGenerated: number;
  followUpRequired: number;
  conversionRate: number;
  dailyActivity: Array<{ date: string; total: number; answered: number; failed: number }>;
  languageDistribution: { gu: number; hi: number; en: number; other: number };
  durationBuckets: { under1m: number; m1to3: number; m3to5: number; m5to10: number; above10m: number };
  insights: string[];
  recentCalls: Array<{
    id: string;
    customerName?: string | null;
    phoneNumber: string;
    direction: string;
    language: string;
    startedAt?: string | null;
    durationSeconds: number;
    status: string;
    tags?: VoiceTagItem[];
    contactTags?: VoiceTagItem[];
  }>;
  recentQualifiedLeads: Array<{
    id: string;
    name: string;
    whatsappNumber: string;
    destination?: string | null;
    travelStartDate?: string | null;
    adults?: number | null;
    budget?: number | null;
    leadStatus: string;
    updatedAt?: string;
  }>;
  upcomingFollowUps: Array<{
    id: string;
    contactId: string;
    type: string;
    status: string;
    scheduledAt: string;
    notes?: string | null;
  }>;
  latencyTelemetry?: {
    source: 'live_call' | 'test';
    measuredTurns: number;
    successfulCalls: number;
    avgMs: number;
    medianMs: number;
    p90Ms: number;
    p95Ms: number;
    maxMs: number;
  };
}

interface Props {
  availableTags?: VoiceTagItem[];
  onOpenCallDetails: (id: string) => void;
  onNavigateTab: (tab: 'live' | 'history') => void;
}

const formatDuration = (sec: number) => {
  if (!sec || sec <= 0) return '0m 0s';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s}s`;
};

export const VoiceOverviewTab: React.FC<Props> = ({ availableTags = [], onOpenCallDetails, onNavigateTab }) => {
  const [range, setRange] = useState('7d');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [data, setData] = useState<OverviewData | null>(null);
  const [providers, setProviders] = useState<ProviderHealth[]>([]);
  const [sttStatus, setSttStatus] = useState<SttHealthStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [lastUpdated, setLastUpdated] = useState<string>('');
  const [recentSearch, setRecentSearch] = useState('');
  const [recentStatus, setRecentStatus] = useState('all');
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [tagMatchMode, setTagMatchMode] = useState<'any' | 'all'>('any');

  const fetchOverview = async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ range });
      if (range === 'custom' && customStart) qs.set('startDate', customStart);
      if (range === 'custom' && customEnd) qs.set('endDate', customEnd);
      if (selectedTagIds.length > 0) {
        qs.set('tagIds', selectedTagIds.join(','));
        qs.set('tagMatch', tagMatchMode);
      }

      const [ovRes, healthRes] = await Promise.all([
        fetch(`/api/voice/overview?${qs.toString()}`, { credentials: 'include' }),
        fetch('/api/voice/health', { credentials: 'include' }),
      ]);

      if (!ovRes.ok) throw new Error(`Overview API failed (${ovRes.status})`);
      setData(await ovRes.json());

      if (healthRes.ok) {
        const h = await healthRes.json();
        setProviders(h.providers || []);
        if (h.stt) setSttStatus(h.stt);
      }
      setLastUpdated(new Date().toLocaleTimeString());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load analytics');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchOverview();
    const timer = setInterval(() => void fetchOverview(), 15000);
    return () => clearInterval(timer);
  }, [range, customStart, customEnd]);

  const pct = (part: number, total: number) => (total > 0 ? `${Math.round((part / total) * 100)}%` : '0%');

  const filteredRecentCalls = (data?.recentCalls || []).filter((c) => {
    const matchStatus = recentStatus === 'all' || c.status === recentStatus;
    const q = recentSearch.trim().toLowerCase();
    const matchSearch =
      !q || c.phoneNumber.toLowerCase().includes(q) || (c.customerName || '').toLowerCase().includes(q);
    return matchStatus && matchSearch;
  });

  const kpiCards = data
    ? [
        {
          label: 'Total Calls',
          value: data.totalCalls,
          sub: data.totalChangePct !== null ? `${data.totalChangePct >= 0 ? '+' : ''}${data.totalChangePct}% vs prev` : 'Prev: N/A',
          icon: PhoneCall,
          onClick: () => onNavigateTab('history'),
        },
        { label: 'Inbound Calls', value: data.inboundCalls, sub: `${pct(data.inboundCalls, data.totalCalls)} of total`, icon: PhoneIncoming, onClick: () => onNavigateTab('history') },
        { label: 'Outbound Calls', value: data.outboundCalls, sub: `${pct(data.outboundCalls, data.totalCalls)} of total`, icon: PhoneOutgoing, onClick: () => onNavigateTab('history') },
        { label: 'Answered Calls', value: data.answeredCalls, sub: `Answer rate: ${pct(data.answeredCalls, data.totalCalls)}`, icon: CheckCircle2, onClick: () => onNavigateTab('history') },
        { label: 'Missed Calls', value: data.missedCalls, sub: `Missed rate: ${pct(data.missedCalls, data.totalCalls)}`, icon: PhoneMissed, onClick: () => onNavigateTab('history') },
        { label: 'Failed Calls', value: data.failedCalls, sub: `Failure rate: ${pct(data.failedCalls, data.totalCalls)}`, icon: PhoneOff, onClick: () => onNavigateTab('history') },
        { label: 'Completed Calls', value: data.completedCalls, sub: `Completion: ${pct(data.completedCalls, data.totalCalls)}`, icon: Activity, onClick: () => onNavigateTab('history') },
        { label: 'Avg Call Duration', value: formatDuration(data.avgDurationSeconds), sub: 'Eligible calls', icon: Clock, onClick: () => onNavigateTab('history') },
        { label: 'Qualified Leads', value: data.qualifiedLeads, sub: 'From voice calls', icon: Users, onClick: () => onNavigateTab('history') },
        { label: 'Confirmed Bookings', value: data.bookingsGenerated, sub: 'Linked bookings', icon: Calendar, onClick: () => onNavigateTab('history') },
        { label: 'Follow-ups', value: data.followUpRequired, sub: 'Pending / callback', icon: BarChart3, onClick: () => onNavigateTab('live') },
        { label: 'Conversion Rate', value: `${data.conversionRate}%`, sub: 'Bookings / Qualified', icon: TrendingUp, onClick: () => onNavigateTab('history') },
      ]
    : [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Enterprise Header Bar */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          padding: 16,
          background: '#fff',
          border: '1px solid #e2e8f0',
          borderRadius: 12,
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: '#0f172a' }}>Live System Status:</span>
          {providers.map((p) => (
            <span
              key={p.provider}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '4px 10px',
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 600,
                background: p.ok ? '#ecfdf5' : '#fef2f2',
                color: p.ok ? '#047857' : '#b91c1c',
                border: `1px solid ${p.ok ? '#a7f3d0' : '#fecaca'}`,
              }}
            >
              {p.ok ? <CheckCircle2 size={13} /> : <XCircle size={13} />}
              {p.provider.toUpperCase()}: {p.ok ? 'Connected' : 'Disconnected'}
            </span>
          ))}
          {sttStatus && (
            <span
              title={sttStatus.usageDisclaimer || ''}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '4px 10px',
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 600,
                background: sttStatus.limitReached ? '#fef2f2' : sttStatus.activeForCalls ? '#ecfdf5' : '#f8fafc',
                color: sttStatus.limitReached ? '#b91c1c' : sttStatus.activeForCalls ? '#047857' : '#475569',
                border: `1px solid ${sttStatus.limitReached ? '#fecaca' : sttStatus.activeForCalls ? '#a7f3d0' : '#cbd5e1'}`,
              }}
            >
              STT:{' '}
              {sttStatus.limitReached
                ? `Limit Reached (${sttStatus.estimatedAudioMinutesUsed.toFixed(1)}/${sttStatus.maxAudioMinutes}m est.)`
                : sttStatus.activeForCalls
                  ? `Sarvam ${sttStatus.model} (${sttStatus.estimatedAudioMinutesUsed.toFixed(1)}/${sttStatus.maxAudioMinutes}m est.)`
                  : sttStatus.sttProvider === 'sarvam_saaras'
                    ? `Sarvam Blocked (${sttStatus.blockedReason || 'disabled'})`
                    : 'Twilio Gather (Legacy)'}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <select
            value={range}
            onChange={(e) => setRange(e.target.value)}
            style={{ padding: '7px 10px', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 13, background: '#fff' }}
          >
            <option value="today">Today</option>
            <option value="yesterday">Yesterday</option>
            <option value="7d">Last 7 Days</option>
            <option value="30d">Last 30 Days</option>
            <option value="this_month">This Month</option>
            <option value="last_month">Last Month</option>
            <option value="this_year">This Year</option>
            <option value="custom">Custom Range</option>
          </select>

          {range === 'custom' && (
            <>
              <input type="date" value={customStart} onChange={(e) => setCustomStart(e.target.value)} style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 12 }} />
              <input type="date" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)} style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 12 }} />
            </>
          )}

          <button
            onClick={() => void fetchOverview()}
            disabled={loading}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '7px 12px',
              borderRadius: 6,
              border: '1px solid #cbd5e1',
              background: '#fff',
              cursor: 'pointer',
              fontSize: 13,
            }}
          >
            <RefreshCw size={14} />
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
          {lastUpdated && <span style={{ fontSize: 12, color: '#64748b' }}>Updated {lastUpdated}</span>}
        </div>
      </div>

      {error && (
        <div style={{ padding: 12, borderRadius: 8, background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', fontSize: 13 }}>
          {error}
        </div>
      )}

      {/* 12 Enterprise KPI Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))', gap: 14 }}>
        {kpiCards.map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.label}
              onClick={card.onClick}
              style={{
                padding: 16,
                borderRadius: 10,
                border: '1px solid #e2e8f0',
                background: '#fff',
                cursor: 'pointer',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: 6,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#64748b', fontSize: 13 }}>
                <span>{card.label}</span>
                <Icon size={16} color="#2563eb" />
              </div>
              <div style={{ fontSize: 28, fontWeight: 700, color: '#0f172a', lineHeight: 1.1 }}>{card.value}</div>
              <div style={{ fontSize: 12, color: '#64748b' }}>{card.sub}</div>
            </div>
          );
        })}
      </div>

      {/* Analytics Breakdown Grid */}
      {data && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16 }}>
          {/* Daily Call Activity */}
          <div style={{ padding: 16, borderRadius: 10, border: '1px solid #e2e8f0', background: '#fff' }}>
            <h3 style={{ margin: '0 0 12px', fontSize: 16, color: '#0f172a' }}>Daily Call Activity</h3>
            {data.dailyActivity.length === 0 ? (
              <div style={{ fontSize: 13, color: '#64748b' }}>No call activity in selected range.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {data.dailyActivity.slice(-7).map((d) => (
                  <div key={d.date} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, borderBottom: '1px solid #f1f5f9', paddingBottom: 4 }}>
                    <span>{d.date}</span>
                    <span>
                      Total: <strong>{d.total}</strong> | Ans: <strong style={{ color: '#16a34a' }}>{d.answered}</strong> | Fail: <strong style={{ color: '#dc2626' }}>{d.failed}</strong>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Language Distribution */}
          <div style={{ padding: 16, borderRadius: 10, border: '1px solid #e2e8f0', background: '#fff' }}>
            <h3 style={{ margin: '0 0 12px', fontSize: 16, color: '#0f172a' }}>Language Distribution</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
              {[
                ['Gujarati (gu / gu-en)', data.languageDistribution.gu],
                ['Hindi (hi / hi-en)', data.languageDistribution.hi],
                ['English (en)', data.languageDistribution.en],
                ['Other Languages', data.languageDistribution.other],
              ].map(([lbl, cnt]) => (
                <div key={String(lbl)} style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>{lbl}</span>
                  <strong>{cnt} ({pct(Number(cnt), data.totalCalls)})</strong>
                </div>
              ))}
            </div>
          </div>

          {/* Call Duration & Insights */}
          <div style={{ padding: 16, borderRadius: 10, border: '1px solid #e2e8f0', background: '#fff' }}>
            <h3 style={{ margin: '0 0 12px', fontSize: 16, color: '#0f172a' }}>Business Performance Insights</h3>
            {data.insights.length === 0 ? (
              <div style={{ fontSize: 13, color: '#64748b' }}>Insufficient call data for insights yet.</div>
            ) : (
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: '#334155', display: 'grid', gap: 6 }}>
                {data.insights.map((ins, i) => (
                  <li key={i}>{ins}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* Recent Call Activity */}
      <div style={{ padding: 16, borderRadius: 10, border: '1px solid #e2e8f0', background: '#fff' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 12 }}>
          <h3 style={{ margin: 0, fontSize: 17, color: '#0f172a' }}>Recent Call Activity</h3>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              type="text"
              placeholder="Search name or phone..."
              value={recentSearch}
              onChange={(e) => setRecentSearch(e.target.value)}
              style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 13 }}
            />
            <select value={recentStatus} onChange={(e) => setRecentStatus(e.target.value)} style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 13 }}>
              <option value="all">All Statuses</option>
              <option value="completed">Completed</option>
              <option value="ringing">Ringing</option>
              <option value="failed">Failed</option>
              <option value="transferred">Transferred</option>
            </select>
            <button onClick={() => onNavigateTab('history')} style={{ padding: '6px 12px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#f8fafc', cursor: 'pointer', fontSize: 13 }}>
              View All
            </button>
          </div>
        </div>
        {availableTags.length > 0 && (
          <div style={{ marginBottom: 10 }}>
            <TagFilterBar
              availableTags={availableTags}
              selectedTagIds={selectedTagIds}
              matchMode={tagMatchMode}
              onChangeTags={setSelectedTagIds}
              onChangeMatchMode={setTagMatchMode}
            />
          </div>
        )}

        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ background: '#f8fafc', textAlign: 'left', color: '#475569' }}>
                <th style={{ padding: 10 }}>Customer</th>
                <th style={{ padding: 10 }}>Phone</th>
                <th style={{ padding: 10 }}>Direction</th>
                <th style={{ padding: 10 }}>Language</th>
                <th style={{ padding: 10 }}>Tags</th>
                <th style={{ padding: 10 }}>Duration</th>
                <th style={{ padding: 10 }}>Status</th>
                <th style={{ padding: 10 }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {filteredRecentCalls.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ padding: 16, textAlign: 'center', color: '#64748b' }}>
                    No recent calls found.
                  </td>
                </tr>
              ) : (
                filteredRecentCalls.map((c) => (
                  <tr key={c.id} style={{ borderTop: '1px solid #e2e8f0' }}>
                    <td style={{ padding: 10 }}>{c.customerName || 'Unknown Caller'}</td>
                    <td style={{ padding: 10 }}>{c.phoneNumber}</td>
                    <td style={{ padding: 10 }}>{c.direction}</td>
                    <td style={{ padding: 10 }}>{c.language}</td>
                    <td style={{ padding: 10 }}>
                      <TagBadgeList tags={c.tags} contactTags={c.contactTags} maxVisible={2} />
                    </td>
                    <td style={{ padding: 10 }}>{formatDuration(c.durationSeconds)}</td>
                    <td style={{ padding: 10 }}>{c.status}</td>
                    <td style={{ padding: 10 }}>
                      <button onClick={() => onOpenCallDetails(c.id)} style={{ padding: '4px 10px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', cursor: 'pointer' }}>
                        Details
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Recent Qualified Leads & Upcoming Follow-ups */}
      {data && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
          <div style={{ padding: 16, borderRadius: 10, border: '1px solid #e2e8f0', background: '#fff' }}>
            <h3 style={{ margin: '0 0 10px', fontSize: 16, color: '#0f172a' }}>Recent Qualified Leads</h3>
            {data.recentQualifiedLeads.length === 0 ? (
              <div style={{ fontSize: 13, color: '#64748b' }}>No qualified leads yet.</div>
            ) : (
              <div style={{ display: 'grid', gap: 8, fontSize: 13 }}>
                {data.recentQualifiedLeads.map((l) => (
                  <div key={l.id} style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid #f1f5f9', paddingBottom: 6 }}>
                    <div>
                      <strong>{l.name}</strong> ({l.whatsappNumber})
                      <div style={{ fontSize: 12, color: '#64748b' }}>
                        Dest: {l.destination || 'N/A'} | Budget: {l.budget || 'N/A'}
                      </div>
                    </div>
                    <span style={{ fontSize: 12, fontWeight: 600, color: '#2563eb' }}>{l.leadStatus}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div style={{ padding: 16, borderRadius: 10, border: '1px solid #e2e8f0', background: '#fff' }}>
            <h3 style={{ margin: '0 0 10px', fontSize: 16, color: '#0f172a' }}>Upcoming Follow-ups</h3>
            {data.upcomingFollowUps.length === 0 ? (
              <div style={{ fontSize: 13, color: '#64748b' }}>No upcoming follow-ups.</div>
            ) : (
              <div style={{ display: 'grid', gap: 8, fontSize: 13 }}>
                {data.upcomingFollowUps.map((f) => (
                  <div key={f.id} style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid #f1f5f9', paddingBottom: 6 }}>
                    <div>
                      <strong>{f.type.toUpperCase()}</strong> — {f.notes || 'Follow-up scheduled'}
                      <div style={{ fontSize: 12, color: '#64748b' }}>{new Date(f.scheduledAt).toLocaleString()}</div>
                    </div>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>{f.status}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {data && (
        <div style={{ padding: 16, borderRadius: 10, border: '1px solid #e2e8f0', background: '#fff' }}>
          <h3 style={{ margin: '0 0 8px', fontSize: 16, color: '#0f172a' }}>
            Live Call Server Turn Telemetry (Twilio HTTP Webhook)
          </h3>
          {!data.latencyTelemetry || data.latencyTelemetry.measuredTurns === 0 ? (
            <div style={{ fontSize: 13, color: '#64748b' }}>
              No live call turns recorded in this server session yet (test metrics are excluded).
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10, fontSize: 13 }}>
              <div><strong>Measured Turns:</strong> {data.latencyTelemetry.measuredTurns}</div>
              <div><strong>Successful Calls:</strong> {data.latencyTelemetry.successfulCalls}</div>
              <div><strong>Average:</strong> {Math.round(data.latencyTelemetry.avgMs)} ms</div>
              <div><strong>Median:</strong> {Math.round(data.latencyTelemetry.medianMs)} ms</div>
              <div><strong>p90:</strong> {Math.round(data.latencyTelemetry.p90Ms)} ms</div>
              <div><strong>p95:</strong> {Math.round(data.latencyTelemetry.p95Ms)} ms</div>
              <div><strong>Max:</strong> {Math.round(data.latencyTelemetry.maxMs)} ms</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
