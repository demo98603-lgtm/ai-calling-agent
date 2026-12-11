import React, { useEffect, useState } from 'react';

interface OverviewStats {
  totalCalls: number;
  inboundCalls: number;
  outboundCalls: number;
  answeredCalls: number;
  missedCalls: number;
  completedCalls: number;
  avgDurationSeconds: number;
  qualifiedLeads: number;
  bookingsGenerated: number;
  followUpRequired: number;
}

interface VoiceCallItem {
  id: string;
  provider: string;
  direction: 'inbound' | 'outbound';
  status: string;
  phoneNumber: string;
  customerName?: string | null;
  language: string;
  conversationStage: string;
  durationSeconds: number;
  summary?: string | null;
  recordingUrl?: string | null;
  whatsappShared?: boolean;
  extractedRequirements?: Record<string, unknown>;
  recommendedPackageIds?: string[];
  createdAt: string;
}

interface TranscriptItem {
  id: string;
  speaker: string;
  text: string;
  language: string;
  stage?: string;
  createdAt: string;
}

interface AgentSettings {
  agentName: string;
  provider: 'bolna' | 'twilio' | 'plivo';
  voiceId: string;
  voiceName: string;
  speakingSpeed: number;
  greetingMessage: string;
  workingHoursStart: string;
  workingHoursEnd: string;
  maxCallDurationSeconds: number;
  recordingConsentRequired: boolean;
  dndCheckEnabled: boolean;
}

interface CampaignItem {
  id: string;
  name: string;
  segment: string;
  status: string;
  maxRetries: number;
  completedCount: number;
  answeredCount: number;
  qualifiedCount: number;
}

type TabKey = 'overview' | 'live' | 'history' | 'settings' | 'campaigns';

export const VoiceCalling: React.FC = () => {
  const [tab, setTab] = useState<TabKey>('overview');
  const [overview, setOverview] = useState<OverviewStats | null>(null);
  const [calls, setCalls] = useState<VoiceCallItem[]>([]);
  const [selectedCall, setSelectedCall] = useState<{ call: VoiceCallItem; transcripts: TranscriptItem[] } | null>(null);
  const [settings, setSettings] = useState<AgentSettings | null>(null);
  const [campaigns, setCampaigns] = useState<CampaignItem[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [directionFilter, setDirectionFilter] = useState('all');
  const [outboundPhone, setOutboundPhone] = useState('');
  const [campaignName, setCampaignName] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  const loadAll = async () => {
    try {
      const [ovRes, callsRes, setRes, campRes] = await Promise.all([
        fetch('/api/voice/overview'),
        fetch(`/api/voice/calls?status=${statusFilter}&direction=${directionFilter}&search=${encodeURIComponent(search)}`),
        fetch('/api/voice/settings'),
        fetch('/api/voice/campaigns'),
      ]);
      if (ovRes.ok) setOverview(await ovRes.json());
      if (callsRes.ok) {
        const data = await callsRes.json();
        setCalls(data.items || []);
      }
      if (setRes.ok) setSettings(await setRes.json());
      if (campRes.ok) setCampaigns(await campRes.json());
    } catch {
      setStatusMsg('Failed to load voice calling data.');
    }
  };

  useEffect(() => {
    void loadAll();
  }, [statusFilter, directionFilter]);

  const openCallDetails = async (id: string) => {
    const res = await fetch(`/api/voice/calls/${id}`);
    if (res.ok) {
      setSelectedCall(await res.json());
    }
  };

  const handleOutboundCall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!outboundPhone.trim()) return;
    const res = await fetch('/api/voice/calls/outbound', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenWA-Dashboard' },
      body: JSON.stringify({ phoneNumber: outboundPhone.trim(), bypassHoursCheck: true }),
    });
    if (res.ok) {
      setOutboundPhone('');
      setStatusMsg('Outbound AI call initiated.');
      void loadAll();
    } else {
      const err = await res.json().catch(() => ({}));
      setStatusMsg(err.message || 'Failed to initiate outbound call.');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    const res = await fetch('/api/voice/settings', {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenWA-Dashboard' },
      body: JSON.stringify(settings),
    });
    if (res.ok) {
      setStatusMsg('AI Voice Agent settings saved.');
    }
  };

  const handleCreateCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!campaignName.trim()) return;
    const res = await fetch('/api/voice/campaigns', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenWA-Dashboard' },
      body: JSON.stringify({ name: campaignName.trim(), segment: 'qualified_leads', status: 'draft' }),
    });
    if (res.ok) {
      setCampaignName('');
      setStatusMsg('Campaign created.');
      void loadAll();
    }
  };

  const liveCalls = calls.filter((c) => c.status === 'in_progress' || c.status === 'ringing' || c.status === 'initiated');

  return (
    <div style={{ padding: '24px', maxWidth: 1200, margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 24 }}>AI Voice Calling Agent</h1>
          <p style={{ margin: '4px 0 0', opacity: 0.75 }}>
            Jainam Tours &amp; Travellers — Multilingual AI Travel Sales &amp; Booking Assistant
          </p>
        </div>
        <form onSubmit={handleOutboundCall} style={{ display: 'flex', gap: 8 }}>
          <input
            type="text"
            placeholder="+91 98765 43210"
            value={outboundPhone}
            onChange={(e) => setOutboundPhone(e.target.value)}
            style={{ padding: '8px 12px', borderRadius: 6, border: '1px solid #cbd5e1' }}
          />
          <button type="submit" style={{ padding: '8px 16px', borderRadius: 6, background: '#2563eb', color: '#fff', border: 'none', cursor: 'pointer' }}>
            Start AI Call
          </button>
        </form>
      </div>

      {statusMsg && (
        <div style={{ padding: '10px 14px', marginBottom: 16, borderRadius: 6, background: '#eff6ff', color: '#1e40af' }}>
          {statusMsg}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, marginBottom: 20, borderBottom: '1px solid #e2e8f0', paddingBottom: 8 }}>
        {(['overview', 'live', 'history', 'settings', 'campaigns'] as TabKey[]).map((k) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            style={{
              padding: '8px 14px',
              borderRadius: 6,
              border: 'none',
              cursor: 'pointer',
              background: tab === k ? '#0f172a' : '#f1f5f9',
              color: tab === k ? '#fff' : '#0f172a',
              textTransform: 'capitalize',
            }}
          >
            {k === 'live' ? `Live Calls (${liveCalls.length})` : k}
          </button>
        ))}
      </div>

      {tab === 'overview' && overview && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14 }}>
          {[
            ['Total Calls', overview.totalCalls],
            ['Inbound Calls', overview.inboundCalls],
            ['Outbound Calls', overview.outboundCalls],
            ['Answered', overview.answeredCalls],
            ['Missed', overview.missedCalls],
            ['Completed', overview.completedCalls],
            ['Avg Duration (s)', overview.avgDurationSeconds],
            ['Qualified Leads', overview.qualifiedLeads],
            ['Bookings', overview.bookingsGenerated],
            ['Follow-ups', overview.followUpRequired],
          ].map(([label, val]) => (
            <div key={String(label)} style={{ padding: 16, borderRadius: 8, border: '1px solid #e2e8f0', background: '#fff' }}>
              <div style={{ fontSize: 12, opacity: 0.7 }}>{label}</div>
              <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4 }}>{val}</div>
            </div>
          ))}
        </div>
      )}

      {(tab === 'live' || tab === 'history') && (
        <div>
          {tab === 'history' && (
            <div style={{ display: 'flex', gap: 10, marginBottom: 14 }}>
              <input
                type="text"
                placeholder="Search name or phone..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void loadAll()}
                style={{ padding: '8px 12px', borderRadius: 6, border: '1px solid #cbd5e1', flex: 1 }}
              />
              <select value={directionFilter} onChange={(e) => setDirectionFilter(e.target.value)} style={{ padding: 8, borderRadius: 6 }}>
                <option value="all">All Directions</option>
                <option value="inbound">Inbound</option>
                <option value="outbound">Outbound</option>
              </select>
              <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} style={{ padding: 8, borderRadius: 6 }}>
                <option value="all">All Statuses</option>
                <option value="completed">Completed</option>
                <option value="in_progress">In Progress</option>
                <option value="transferred">Transferred</option>
                <option value="missed">Missed</option>
              </select>
            </div>
          )}

          <table style={{ width: '100%', borderCollapse: 'collapse', background: '#fff', border: '1px solid #e2e8f0' }}>
            <thead>
              <tr style={{ background: '#f8fafc', textAlign: 'left' }}>
                <th style={{ padding: 10 }}>Customer</th>
                <th style={{ padding: 10 }}>Phone</th>
                <th style={{ padding: 10 }}>Direction</th>
                <th style={{ padding: 10 }}>Language</th>
                <th style={{ padding: 10 }}>Stage</th>
                <th style={{ padding: 10 }}>Status</th>
                <th style={{ padding: 10 }}>Duration</th>
                <th style={{ padding: 10 }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {(tab === 'live' ? liveCalls : calls).map((c) => (
                <tr key={c.id} style={{ borderTop: '1px solid #e2e8f0' }}>
                  <td style={{ padding: 10 }}>{c.customerName || 'Unknown Caller'}</td>
                  <td style={{ padding: 10 }}>{c.phoneNumber}</td>
                  <td style={{ padding: 10 }}>{c.direction}</td>
                  <td style={{ padding: 10 }}>{c.language}</td>
                  <td style={{ padding: 10 }}>{c.conversationStage}</td>
                  <td style={{ padding: 10 }}>{c.status}</td>
                  <td style={{ padding: 10 }}>{c.durationSeconds}s</td>
                  <td style={{ padding: 10 }}>
                    <button onClick={() => void openCallDetails(c.id)} style={{ padding: '4px 10px', cursor: 'pointer' }}>
                      Details
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'settings' && settings && (
        <form onSubmit={handleSaveSettings} style={{ display: 'grid', gap: 12, maxWidth: 600, background: '#fff', padding: 20, borderRadius: 8, border: '1px solid #e2e8f0' }}>
          <label>
            Agent Name
            <input
              type="text"
              value={settings.agentName}
              onChange={(e) => setSettings({ ...settings, agentName: e.target.value })}
              style={{ width: '100%', padding: 8, marginTop: 4 }}
            />
          </label>
          <label>
            Voice Provider
            <select
              value={settings.provider}
              onChange={(e) => setSettings({ ...settings, provider: e.target.value as AgentSettings['provider'] })}
              style={{ width: '100%', padding: 8, marginTop: 4 }}
            >
              <option value="bolna">Bolna AI</option>
              <option value="twilio">Twilio</option>
              <option value="plivo">Plivo</option>
            </select>
          </label>
          <label>
            Greeting Message
            <textarea
              rows={3}
              value={settings.greetingMessage}
              onChange={(e) => setSettings({ ...settings, greetingMessage: e.target.value })}
              style={{ width: '100%', padding: 8, marginTop: 4 }}
            />
          </label>
          <div style={{ display: 'flex', gap: 12 }}>
            <label style={{ flex: 1 }}>
              Working Hours Start
              <input
                type="text"
                value={settings.workingHoursStart}
                onChange={(e) => setSettings({ ...settings, workingHoursStart: e.target.value })}
                style={{ width: '100%', padding: 8, marginTop: 4 }}
              />
            </label>
            <label style={{ flex: 1 }}>
              Working Hours End
              <input
                type="text"
                value={settings.workingHoursEnd}
                onChange={(e) => setSettings({ ...settings, workingHoursEnd: e.target.value })}
                style={{ width: '100%', padding: 8, marginTop: 4 }}
              />
            </label>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              type="checkbox"
              checked={settings.dndCheckEnabled}
              onChange={(e) => setSettings({ ...settings, dndCheckEnabled: e.target.checked })}
            />
            Enforce DND &amp; Opt-Out Compliance
          </label>
          <button type="submit" style={{ padding: '10px 16px', background: '#2563eb', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}>
            Save Settings
          </button>
        </form>
      )}

      {tab === 'campaigns' && (
        <div>
          <form onSubmit={handleCreateCampaign} style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
            <input
              type="text"
              placeholder="New outbound campaign name..."
              value={campaignName}
              onChange={(e) => setCampaignName(e.target.value)}
              style={{ padding: '8px 12px', borderRadius: 6, border: '1px solid #cbd5e1', flex: 1, maxWidth: 360 }}
            />
            <button type="submit" style={{ padding: '8px 16px', background: '#2563eb', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}>
              Create Campaign
            </button>
          </form>
          <div style={{ display: 'grid', gap: 10 }}>
            {campaigns.map((camp) => (
              <div key={camp.id} style={{ padding: 14, border: '1px solid #e2e8f0', borderRadius: 8, background: '#fff', display: 'flex', justifyContent: 'space-between' }}>
                <div>
                  <strong>{camp.name}</strong> ({camp.segment})
                </div>
                <div>
                  Status: {camp.status} | Completed: {camp.completedCount} | Qualified: {camp.qualifiedCount}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {selectedCall && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', justifyContent: 'flex-end', zIndex: 1000 }}>
          <div style={{ width: 480, background: '#fff', height: '100%', padding: 24, overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={{ margin: 0 }}>Call Details</h2>
              <button onClick={() => setSelectedCall(null)} style={{ cursor: 'pointer' }}>Close</button>
            </div>
            <p><strong>Phone:</strong> {selectedCall.call.phoneNumber}</p>
            <p><strong>Status:</strong> {selectedCall.call.status} | <strong>Language:</strong> {selectedCall.call.language}</p>
            <p><strong>Summary:</strong> {selectedCall.call.summary || 'No summary yet.'}</p>
            <h3>Transcript</h3>
            <div style={{ display: 'grid', gap: 8 }}>
              {selectedCall.transcripts.map((t) => (
                <div key={t.id} style={{ padding: 8, borderRadius: 6, background: t.speaker === 'ai' ? '#eff6ff' : '#f1f5f9' }}>
                  <strong>{t.speaker.toUpperCase()}:</strong> {t.text}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default VoiceCalling;
