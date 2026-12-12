import React, { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  Download,
  RefreshCw,
  XCircle,
} from 'lucide-react';

interface ReportsSummary {
  generatedAt: string;
  period: { startDate: string; endDate: string };
  kpis: {
    totalCalls: number;
    answeredCalls: number;
    missedCalls: number;
    failedCalls: number;
    completedCalls: number;
    transferredCalls: number;
    avgDurationSeconds: number;
    totalTalkSeconds: number;
    answerRate: number;
    qualifiedLeads: number;
    confirmedBookings: number;
    followUpsCreated: number;
    bookingConversionRate: number;
  };
  directionBreakdown: {
    inbound: { total: number; answered: number; missed: number; failed: number; answerRate: number; avgDurationSeconds: number };
    outbound: { total: number; answered: number; missed: number; failed: number; answerRate: number; avgDurationSeconds: number };
  };
  languageBreakdown: Array<{
    language: string;
    total: number;
    answered: number;
    failed: number;
    avgDurationSeconds: number;
    qualifiedLeads: number;
  }>;
  durationBuckets: {
    under30s: number;
    s30to60: number;
    m1to3: number;
    m3to5: number;
    m5to10: number;
    above10m: number;
  };
  dailyTrends: Array<{
    date: string;
    total: number;
    inbound: number;
    outbound: number;
    answered: number;
    missed: number;
    failed: number;
  }>;
  agentPerformance: {
    agentName: string;
    totalCalls: number;
    answeredCalls: number;
    completedCalls: number;
    transferredCalls: number;
    failedCalls: number;
    avgDurationSeconds: number;
    qualifiedLeads: number;
    completionRate: number;
  };
  campaigns: Array<{
    id: string;
    name: string;
    objective: string;
    status: string;
    answeredCount: number;
    qualifiedCount: number;
    failedCount: number;
    completedCount: number;
  }>;
}

const formatDuration = (seconds: number): string => {
  const s = Math.max(0, Math.floor(seconds || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}m ${rem}s`;
};

export const VoiceReportsTab: React.FC = () => {
  const [data, setData] = useState<ReportsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [range, setRange] = useState('7d');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [direction, setDirection] = useState('all');
  const [campaignId, setCampaignId] = useState('all');
  const [language, setLanguage] = useState('all');
  const [status, setStatus] = useState('all');

  const buildParams = useCallback(() => {
    const p = new URLSearchParams({
      range,
      direction,
      campaignId,
      language,
      status,
    });
    if (range === 'custom' && startDate && endDate) {
      p.set('startDate', startDate);
      p.set('endDate', endDate);
    }
    return p;
  }, [range, startDate, endDate, direction, campaignId, language, status]);

  const loadReports = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/voice/reports/summary?${buildParams().toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setData(await res.json());
    } catch (err) {
      setError((err as Error).message || 'Failed to load reports');
    } finally {
      setLoading(false);
    }
  }, [buildParams]);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  const clearFilters = () => {
    setRange('7d');
    setStartDate('');
    setEndDate('');
    setDirection('all');
    setCampaignId('all');
    setLanguage('all');
    setStatus('all');
  };

  const handleExport = async () => {
    const url = `/api/voice/reports/export?${buildParams().toString()}`;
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
      const filename = match?.[1] || `voice-reports-${new Date().toISOString().slice(0, 10)}.csv`;
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (err) {
      setError((err as Error).message || 'Failed to download reports CSV.');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Header */}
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
          <h2 style={{ margin: 0, fontSize: 20, color: '#0f172a', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
            <BarChart3 size={20} color="#2563eb" />
            Reports &amp; Analytics
          </h2>
          <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>
            Last Updated: {data?.generatedAt ? new Date(data.generatedAt).toLocaleString() : 'Loading...'}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            onClick={() => void loadReports()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '8px 14px',
              borderRadius: 8,
              border: '1px solid #cbd5e1',
              background: '#fff',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <RefreshCw size={14} />
            Refresh
          </button>
          <button
            onClick={handleExport}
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
        <select value={range} onChange={(e) => setRange(e.target.value)} style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}>
          <option value="today">Today</option>
          <option value="yesterday">Yesterday</option>
          <option value="7d">Last 7 Days</option>
          <option value="30d">Last 30 Days</option>
          <option value="month">This Month</option>
          <option value="year">This Year</option>
          <option value="custom">Custom Range</option>
        </select>
        {range === 'custom' && (
          <>
            <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }} />
            <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }} />
          </>
        )}
        <select value={direction} onChange={(e) => setDirection(e.target.value)} style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}>
          <option value="all">All Directions</option>
          <option value="inbound">Inbound</option>
          <option value="outbound">Outbound</option>
        </select>
        <select value={language} onChange={(e) => setLanguage(e.target.value)} style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}>
          <option value="all">All Languages</option>
          <option value="gu">Gujarati</option>
          <option value="hi">Hindi</option>
          <option value="en">English</option>
          <option value="gu-en">Gujarati-English</option>
          <option value="hi-en">Hindi-English</option>
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value)} style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}>
          <option value="all">All Statuses</option>
          <option value="completed">Completed</option>
          <option value="answered">Answered</option>
          <option value="missed">Missed</option>
          <option value="failed">Failed</option>
          <option value="transferred">Transferred</option>
        </select>
        <select value={campaignId} onChange={(e) => setCampaignId(e.target.value)} style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}>
          <option value="all">All Campaigns</option>
          {(data?.campaigns || []).map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
        <button
          onClick={clearFilters}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '8px 10px', borderRadius: 8, border: '1px solid #e2e8f0', background: '#f8fafc', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
        >
          <XCircle size={13} /> Clear
        </button>
      </div>

      {error && (
        <div style={{ padding: 20, background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 10, color: '#b91c1c' }}>
          Error loading reports: {error}
        </div>
      )}

      {loading && !data ? (
        <div style={{ padding: 36, textAlign: 'center', color: '#64748b', background: '#fff', borderRadius: 12, border: '1px solid #e2e8f0' }}>
          Loading analytics...
        </div>
      ) : data ? (
        <>
          {/* 12 KPI Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: 12 }}>
            {[
              { label: 'Total Calls', val: data.kpis.totalCalls },
              { label: 'Answered Calls', val: data.kpis.answeredCalls },
              { label: 'Missed Calls', val: data.kpis.missedCalls },
              { label: 'Failed Calls', val: data.kpis.failedCalls },
              { label: 'Completed Calls', val: data.kpis.completedCalls },
              { label: 'Avg Call Duration', val: formatDuration(data.kpis.avgDurationSeconds) },
              { label: 'Total Talk Time', val: formatDuration(data.kpis.totalTalkSeconds) },
              { label: 'Answer Rate', val: `${data.kpis.answerRate}%` },
              { label: 'Qualified Leads', val: data.kpis.qualifiedLeads },
              { label: 'Confirmed Bookings', val: data.kpis.confirmedBookings },
              { label: 'Follow-ups Created', val: data.kpis.followUpsCreated },
              { label: 'Booking Conversion', val: `${data.kpis.bookingConversionRate}%` },
            ].map((k) => (
              <div key={k.label} style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: 14 }}>
                <div style={{ fontSize: 12, color: '#64748b' }}>{k.label}</div>
                <div style={{ fontSize: 22, fontWeight: 700, color: '#0f172a', marginTop: 4 }}>{k.val}</div>
              </div>
            ))}
          </div>

          {/* Inbound vs Outbound & Duration Buckets */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 16 }}>
              <h3 style={{ margin: '0 0 12px', fontSize: 15, color: '#0f172a' }}>Inbound vs Outbound</h3>
              <div style={{ display: 'grid', gap: 10, fontSize: 13 }}>
                <div style={{ padding: 10, borderRadius: 8, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                  <strong>Inbound:</strong> {data.directionBreakdown.inbound.total} calls •{' '}
                  {data.directionBreakdown.inbound.answered} answered ({data.directionBreakdown.inbound.answerRate}%) • Avg{' '}
                  {formatDuration(data.directionBreakdown.inbound.avgDurationSeconds)}
                </div>
                <div style={{ padding: 10, borderRadius: 8, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                  <strong>Outbound:</strong> {data.directionBreakdown.outbound.total} calls •{' '}
                  {data.directionBreakdown.outbound.answered} answered ({data.directionBreakdown.outbound.answerRate}%) • Avg{' '}
                  {formatDuration(data.directionBreakdown.outbound.avgDurationSeconds)}
                </div>
              </div>
            </div>

            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 16 }}>
              <h3 style={{ margin: '0 0 12px', fontSize: 15, color: '#0f172a' }}>Call Duration Distribution</h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, fontSize: 12 }}>
                <div style={{ padding: 8, background: '#f8fafc', borderRadius: 6 }}>Under 30s: <strong>{data.durationBuckets.under30s}</strong></div>
                <div style={{ padding: 8, background: '#f8fafc', borderRadius: 6 }}>30s – 1m: <strong>{data.durationBuckets.s30to60}</strong></div>
                <div style={{ padding: 8, background: '#f8fafc', borderRadius: 6 }}>1 – 3m: <strong>{data.durationBuckets.m1to3}</strong></div>
                <div style={{ padding: 8, background: '#f8fafc', borderRadius: 6 }}>3 – 5m: <strong>{data.durationBuckets.m3to5}</strong></div>
                <div style={{ padding: 8, background: '#f8fafc', borderRadius: 6 }}>5 – 10m: <strong>{data.durationBuckets.m5to10}</strong></div>
                <div style={{ padding: 8, background: '#f8fafc', borderRadius: 6 }}>10m+: <strong>{data.durationBuckets.above10m}</strong></div>
              </div>
            </div>
          </div>

          {/* Language Analytics */}
          <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 16, overflowX: 'auto' }}>
            <h3 style={{ margin: '0 0 12px', fontSize: 15, color: '#0f172a' }}>Language-wise Analytics</h3>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: '#f8fafc', textAlign: 'left', color: '#475569' }}>
                  <th style={{ padding: 10 }}>Language</th>
                  <th style={{ padding: 10 }}>Total Calls</th>
                  <th style={{ padding: 10 }}>Answered</th>
                  <th style={{ padding: 10 }}>Failed</th>
                  <th style={{ padding: 10 }}>Avg Duration</th>
                  <th style={{ padding: 10 }}>Qualified Leads</th>
                </tr>
              </thead>
              <tbody>
                {data.languageBreakdown.length === 0 ? (
                  <tr><td colSpan={6} style={{ padding: 16, textAlign: 'center', color: '#64748b' }}>No language data in this period.</td></tr>
                ) : (
                  data.languageBreakdown.map((l) => (
                    <tr key={l.language} style={{ borderTop: '1px solid #f1f5f9' }}>
                      <td style={{ padding: 10, fontWeight: 600, textTransform: 'uppercase' }}>{l.language}</td>
                      <td style={{ padding: 10 }}>{l.total}</td>
                      <td style={{ padding: 10 }}>{l.answered}</td>
                      <td style={{ padding: 10 }}>{l.failed}</td>
                      <td style={{ padding: 10 }}>{formatDuration(l.avgDurationSeconds)}</td>
                      <td style={{ padding: 10 }}>{l.qualifiedLeads}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Daily Trends */}
          <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 16, overflowX: 'auto' }}>
            <h3 style={{ margin: '0 0 12px', fontSize: 15, color: '#0f172a' }}>Date-wise Call Trends</h3>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: '#f8fafc', textAlign: 'left', color: '#475569' }}>
                  <th style={{ padding: 10 }}>Date</th>
                  <th style={{ padding: 10 }}>Total</th>
                  <th style={{ padding: 10 }}>Inbound</th>
                  <th style={{ padding: 10 }}>Outbound</th>
                  <th style={{ padding: 10 }}>Answered</th>
                  <th style={{ padding: 10 }}>Missed</th>
                  <th style={{ padding: 10 }}>Failed</th>
                </tr>
              </thead>
              <tbody>
                {data.dailyTrends.length === 0 ? (
                  <tr><td colSpan={7} style={{ padding: 16, textAlign: 'center', color: '#64748b' }}>No daily activity in this period.</td></tr>
                ) : (
                  data.dailyTrends.map((d) => (
                    <tr key={d.date} style={{ borderTop: '1px solid #f1f5f9' }}>
                      <td style={{ padding: 10, fontWeight: 600 }}>{d.date}</td>
                      <td style={{ padding: 10 }}>{d.total}</td>
                      <td style={{ padding: 10 }}>{d.inbound}</td>
                      <td style={{ padding: 10 }}>{d.outbound}</td>
                      <td style={{ padding: 10, color: '#047857' }}>{d.answered}</td>
                      <td style={{ padding: 10, color: '#b45309' }}>{d.missed}</td>
                      <td style={{ padding: 10, color: '#b91c1c' }}>{d.failed}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
};
