import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { VoiceOverviewTab } from './VoiceOverviewTab';
import { VoiceLiveCallsTab } from './VoiceLiveCallsTab';
import { VoiceHistoryTab } from './VoiceHistoryTab';
import { VoiceSettingsTab, type VoiceSettingsData } from './VoiceSettingsTab';
import { VoiceCampaignsTab, type VoiceCampaignItem } from './VoiceCampaignsTab';
import { VoiceReportsTab } from './VoiceReportsTab';
import { VoiceConversationIntelligenceTab } from './VoiceConversationIntelligenceTab';
import { VoiceCallDetailsModal, type CallDetailsPayload } from './VoiceCallDetailsModal';
import { useVoiceRolePermissions, type VoiceTagItem } from './VoiceTagManager';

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

type TabKey = 'overview' | 'live' | 'history' | 'settings' | 'campaigns' | 'reports' | 'intelligence';

export const VoiceCalling: React.FC = () => {
  const { canWrite } = useVoiceRolePermissions();
  const [tab, setTab] = useState<TabKey>('overview');
  const [calls, setCalls] = useState<VoiceCallItem[]>([]);
  const [selectedCall, setSelectedCall] = useState<CallDetailsPayload | null>(null);
  const [settings, setSettings] = useState<VoiceSettingsData | null>(null);
  const [campaigns, setCampaigns] = useState<VoiceCampaignItem[]>([]);
  const [availableTags, setAvailableTags] = useState<VoiceTagItem[]>([]);
  const [outboundPhone, setOutboundPhone] = useState('');
  const [outboundPending, setOutboundPending] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [liveCountOverride, setLiveCountOverride] = useState<number | null>(null);

  const loadTags = async () => {
    try {
      const res = await fetch('/api/voice/tags', { credentials: 'include' });
      if (res.ok) {
        const rows = await res.json();
        setAvailableTags(Array.isArray(rows) ? rows : []);
      }
    } catch {
      // non-blocking tag list fetch
    }
  };

  const loadAll = async () => {
    try {
      const [callsRes, liveRes, setRes, campRes, tagsRes] = await Promise.all([
        fetch('/api/voice/calls?take=50', { credentials: 'include' }),
        fetch('/api/voice/calls?liveOnly=true&take=100', { credentials: 'include' }),
        fetch('/api/voice/settings', { credentials: 'include' }),
        fetch('/api/voice/campaigns', { credentials: 'include' }),
        fetch('/api/voice/tags', { credentials: 'include' }),
      ]);
      if (callsRes.ok) {
        const data = await callsRes.json();
        setCalls(data.items || []);
      }
      if (liveRes.ok) {
        const liveData = await liveRes.json();
        setLiveCountOverride(Array.isArray(liveData.items) ? liveData.items.length : 0);
      }
      if (setRes.ok) setSettings(await setRes.json());
      if (campRes.ok) setCampaigns(await campRes.json());
      if (tagsRes.ok) {
        const rows = await tagsRes.json();
        setAvailableTags(Array.isArray(rows) ? rows : []);
      }
    } catch {
      setStatusMsg('Failed to load voice calling data.');
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  useEffect(() => {
    if (!statusMsg) return;
    const t = setTimeout(() => setStatusMsg(''), 5000);
    return () => clearTimeout(t);
  }, [statusMsg]);

  useEffect(() => {
    if (!selectedCall) return;
    const st = selectedCall.call.status;
    if (st !== 'ringing' && st !== 'in_progress' && st !== 'initiated') return;
    const timer = setInterval(() => {
      void openCallDetails(selectedCall.call.id);
    }, 3000);
    return () => clearInterval(timer);
  }, [selectedCall?.call.id, selectedCall?.call.status]);

  const openCallDetails = async (id: string) => {
    const res = await fetch(`/api/voice/calls/${id}`, { credentials: 'include' });
    if (res.ok) {
      setSelectedCall(await res.json());
    }
  };

  const handleOutboundCall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (outboundPending) return;
    const phone = outboundPhone.trim();
    if (!phone) {
      setStatusMsg('Enter a phone number before starting a call.');
      return;
    }
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 15) {
      setStatusMsg('Enter a valid phone number with country code.');
      return;
    }
    setOutboundPending(true);
    try {
      const res = await fetch('/api/voice/calls/outbound', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenWA-Dashboard' },
        body: JSON.stringify({ phoneNumber: phone }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatusMsg(data.message || 'Call initiation was rejected.');
        return;
      }
      if (data?.ok === true && (data.status === 'initiated' || data.status === 'ringing')) {
        setOutboundPhone('');
        setStatusMsg('Outbound AI call initiated.');
        void loadAll();
        return;
      }
      if (data?.status === 'failed') {
        setStatusMsg(data.error || data.summary || 'Provider rejected the outbound call.');
        void loadAll();
        return;
      }
      setStatusMsg('Call initiation returned an unexpected response.');
    } catch {
      setStatusMsg('Could not contact the voice calling service.');
    } finally {
      setOutboundPending(false);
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
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      if (data && typeof data === 'object' && 'agentName' in data) {
        setSettings(data as VoiceSettingsData);
      }
      setStatusMsg('AI Voice Agent settings saved.');
      return;
    }
    const errMsg = data?.error || data?.message || 'Failed to save AI Voice Agent settings.';
    setStatusMsg(errMsg);
    throw new Error(errMsg);
  };

  const liveCalls = calls.filter((c) => c.status === 'in_progress' || c.status === 'ringing' || c.status === 'initiated');

  const isErrorMsg = /fail|error|invalid|not |cannot|400|401|403|404|500/i.test(statusMsg);
  const isSuccessMsg = /saved|initiated|completed|created|ended|transferred|started|success|reset/i.test(statusMsg);

  return (
    <div style={{ padding: '24px', maxWidth: 1200, margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 20 }}>
        <div style={{ flex: '1 1 260px', minWidth: 0 }}>
          <h1 style={{ margin: 0, fontSize: 'clamp(20px, 3vw, 24px)', lineHeight: 1.12, color: '#352D39', overflowWrap: 'anywhere' }}>AI Voice Calling Agent</h1>
          <p style={{ margin: '4px 0 0', color: '#64748b' }}>
            Jainam Tours &amp; Travellers — Multilingual AI Travel Sales &amp; Booking Assistant
          </p>
        </div>
        {canWrite ? (
          <form onSubmit={handleOutboundCall} style={{ display: 'flex', gap: 8 }}>
            <input
              type="text"
              placeholder="+91 98765 43210"
              value={outboundPhone}
              onChange={(e) => setOutboundPhone(e.target.value)}
              style={{ padding: '8px 12px', borderRadius: 6, border: '1px solid #d6cbb5' }}
            />
            <button
              type="submit"
              disabled={outboundPending}
              style={{
                padding: '8px 16px',
                borderRadius: 6,
                background: '#C59B38',
                color: '#fff',
                fontWeight: 600,
                border: 'none',
                cursor: outboundPending ? 'not-allowed' : 'pointer',
                opacity: outboundPending ? 0.7 : 1,
              }}
            >
              {outboundPending ? 'Starting...' : 'Start AI Call'}
            </button>
          </form>
        ) : (
          <span
            style={{
              padding: '6px 12px',
              borderRadius: 999,
              fontSize: 12,
              fontWeight: 600,
              background: '#f1f5f9',
              color: '#475569',
              border: '1px solid #cbd5e1',
            }}
          >
            Read-Only Access
          </span>
        )}
      </div>

      {statusMsg &&
        createPortal(
          <div
            style={{
              position: 'fixed',
              top: 20,
              right: 20,
              zIndex: 100000,
              maxWidth: 420,
              padding: '12px 16px',
              borderRadius: 10,
              background: isErrorMsg ? '#fef2f2' : isSuccessMsg ? '#ecfdf5' : '#fdfbf7',
              color: isErrorMsg ? '#991b1b' : isSuccessMsg ? '#065f46' : '#352D39',
              border: `1px solid ${isErrorMsg ? '#fecaca' : isSuccessMsg ? '#a7f3d0' : '#e5d5b0'}`,
              boxShadow: '0 10px 25px -5px rgba(0,0,0,0.15)',
              display: 'flex',
              alignItems: 'flex-start',
              gap: 10,
              fontSize: 13,
              fontWeight: 500,
            }}
          >
            {isErrorMsg ? (
              <AlertCircle size={18} color="#dc2626" style={{ flexShrink: 0, marginTop: 1 }} />
            ) : isSuccessMsg ? (
              <CheckCircle2 size={18} color="#059669" style={{ flexShrink: 0, marginTop: 1 }} />
            ) : (
              <Info size={18} color="#C59B38" style={{ flexShrink: 0, marginTop: 1 }} />
            )}
            <div style={{ flex: 1, wordBreak: 'break-word' }}>{statusMsg}</div>
            <button
              onClick={() => setStatusMsg('')}
              style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 2, color: 'inherit' }}
            >
              <X size={15} />
            </button>
          </div>,
          document.body,
        )}

      <div style={{ display: 'flex', gap: 8, marginBottom: 20, borderBottom: '2px solid #f1ece1', paddingBottom: 10, flexWrap: 'wrap' }}>
        {(['overview', 'live', 'history', 'settings', 'campaigns', 'reports', 'intelligence'] as TabKey[]).map((k) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            style={{
              padding: '8px 14px',
              borderRadius: 8,
              border: tab === k ? '1px solid #C59B38' : '1px solid transparent',
              cursor: 'pointer',
              background: tab === k ? '#352D39' : '#f8f4ec',
              color: tab === k ? '#fff' : '#352D39',
              fontWeight: 600,
              textTransform: 'capitalize',
            }}
          >
            {k === 'live' ? `Live Calls (${liveCountOverride ?? liveCalls.length})` : k}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <VoiceOverviewTab
          availableTags={availableTags}
          onOpenCallDetails={(id) => void openCallDetails(id)}
          onNavigateTab={(nextTab) => setTab(nextTab)}
        />
      )}

      {tab === 'live' && (
        <VoiceLiveCallsTab
          agentName={settings?.agentName}
          onOpenCallDetails={(id) => void openCallDetails(id)}
          onStatusMessage={(msg) => setStatusMsg(msg)}
          onLiveCountChange={(count) => setLiveCountOverride(count)}
        />
      )}

      {tab === 'history' && (
        <VoiceHistoryTab
          agentName={settings?.agentName}
          availableTags={availableTags}
          onOpenCallDetails={(id) => void openCallDetails(id)}
        />
      )}

      {tab === 'settings' && settings && (
        <VoiceSettingsTab
          settings={settings}
          onChange={(next) => setSettings(next)}
          onSave={handleSaveSettings}
          onStatusMessage={(msg) => setStatusMsg(msg)}
        />
      )}

      {tab === 'campaigns' && (
        <VoiceCampaignsTab
          campaigns={campaigns}
          availableTags={availableTags}
          onTagsChanged={() => void loadTags()}
          onRefresh={() => void loadAll()}
          onStatusMessage={(msg) => setStatusMsg(msg)}
        />
      )}

      {tab === 'reports' && <VoiceReportsTab />}

      {tab === 'intelligence' && <VoiceConversationIntelligenceTab availableTags={availableTags} />}

      {selectedCall && (
        <VoiceCallDetailsModal
          data={selectedCall}
          availableTags={availableTags}
          onTagsChanged={() => void loadTags()}
          onClose={() => setSelectedCall(null)}
          onRefresh={() => {
            void openCallDetails(selectedCall.call.id);
            void loadAll();
          }}
          onActionComplete={(msg) => setStatusMsg(msg)}
        />
      )}
    </div>
  );
};

export default VoiceCalling;
