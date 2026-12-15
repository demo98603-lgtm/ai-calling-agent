import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Bot,
  ExternalLink,
  MessageSquare,
  PhoneForwarded,
  PhoneOff,
  RefreshCw,
  User,
  X,
} from 'lucide-react';
import { RecordTagEditor, useVoiceRolePermissions, type VoiceTagItem } from './VoiceTagManager';

export interface CallDetailsPayload {
  call: {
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
    employeeNotes?: string | null;
    archivedAt?: string | null;
    recordingUrl?: string | null;
    recordingConsent?: boolean;
    transferReason?: string | null;
    whatsappShared?: boolean;
    extractedRequirements?: Record<string, unknown>;
    recommendedPackageIds?: string[];
    intelligenceData?: {
      crmSync?: { status?: string; attempts?: number; lastError?: string | null; updatedAt?: string };
      sttAudit?: Array<{
        rawSttText?: string;
        normalizedText?: string;
        sttProvider?: string;
        sttModel?: string;
        providerRequestId?: string | null;
        processingLatencyMs?: number | null;
        confidence?: number | null;
        confidenceAvailable?: boolean;
        needsClarification?: boolean;
        uncertainEntities?: Array<{ field?: string; rawPhrase?: string; possibleInterpretation?: string; reason?: string }>;
      }>;
    } | null;
    startedAt?: string | null;
    answeredAt?: string | null;
    endedAt?: string | null;
    createdAt: string;
  };
  transcripts: Array<{
    id: string;
    speaker: string;
    text: string;
    language: string;
    stage?: string;
    createdAt: string;
  }>;
  crmContact?: {
    id: string;
    name?: string | null;
    leadStatus?: string | null;
    source?: string | null;
    assignedAgentId?: string | null;
    assignedEmployeeId?: string | null;
  } | null;
  tags?: VoiceTagItem[];
  contactTags?: VoiceTagItem[];
  agentName?: string;
  providerStatus?: {
    livekit?: boolean;
    gemini: boolean;
    sarvam: boolean;
    twilio: boolean;
  };
}

interface VoiceCallDetailsModalProps {
  data: CallDetailsPayload;
  onClose: () => void;
  onRefresh: () => void;
  onActionComplete: (msg: string) => void;
  availableTags?: VoiceTagItem[];
  onTagsChanged?: () => void;
}

const STAGES = [
  'greeting',
  'requirements',
  'destination',
  'dates',
  'travellers',
  'budget',
  'recommendation',
  'follow_up',
  'completed',
];

const formatDateTime = (iso?: string | null): string => {
  if (!iso) return 'N/A';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'N/A';
  return d.toLocaleString();
};

const valOrNotProvided = (val: unknown): string => {
  if (val === null || val === undefined || val === '') return 'Not Provided';
  return String(val);
};

export const VoiceCallDetailsModal: React.FC<VoiceCallDetailsModalProps> = ({
  data,
  onClose,
  onRefresh,
  onActionComplete,
  availableTags = [],
  onTagsChanged,
}) => {
  const { call, transcripts, crmContact, agentName, providerStatus } = data;
  const { canWrite } = useVoiceRolePermissions();
  const [simText, setSimText] = useState('');
  const [busy, setBusy] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editOutcome, setEditOutcome] = useState(call.outcome || '');
  const [editNotes, setEditNotes] = useState(call.employeeNotes || '');
  const [editSummary, setEditSummary] = useState(call.summary || '');
  const [editAgentId, setEditAgentId] = useState(call.assignedEmployeeId || '');
  const [editError, setEditError] = useState<string | null>(null);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setEditOutcome(call.outcome || '');
    setEditNotes(call.employeeNotes || '');
    setEditSummary(call.summary || '');
    setEditAgentId(call.assignedEmployeeId || '');
  }, [call.id, call.outcome, call.employeeNotes, call.summary, call.assignedEmployeeId]);

  const isLive = ['queued', 'initiated', 'ringing', 'answered', 'in_progress', 'transferring'].includes(
    call.status,
  );

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [transcripts.length]);

  const req = call.extractedRequirements || {};
  const currentStageIdx = Math.max(
    0,
    STAGES.findIndex((s) => (call.conversationStage || '').toLowerCase().includes(s)),
  );

  const handleEndCall = async () => {
    if (!window.confirm(`End call with ${call.customerName || call.phoneNumber}?`)) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/voice/calls/${call.id}/hangup`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-Requested-With': 'OpenWA-Dashboard' },
      });
      if (res.ok) {
        onActionComplete('Call ended.');
        onRefresh();
      } else {
        onActionComplete('Failed to end call.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSaveMetadata = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setEditError(null);
    try {
      const payload: Record<string, string | null> = {
        employeeNotes: editNotes.trim() || null,
        summary: editSummary.trim() || null,
        assignedEmployeeId: editAgentId.trim() || null,
      };
      if (editOutcome.trim()) {
        payload.outcome = editOutcome.trim();
      }
      const res = await fetch(`/api/voice/calls/${call.id}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenWA-Dashboard' },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setEditError(Array.isArray(body.message) ? body.message.join(', ') : body.message || 'Failed to update call metadata.');
        return;
      }
      setEditOpen(false);
      onActionComplete('Call metadata updated.');
      onRefresh();
    } catch {
      setEditError('Failed to update call metadata.');
    } finally {
      setBusy(false);
    }
  };

  const handleArchiveToggle = async () => {
    if (busy) return;
    const isArchived = Boolean(call.archivedAt);
    const msg = isArchived
      ? `Restore archived call with ${call.customerName || call.phoneNumber} back to active lists?`
      : `Archive call with ${call.customerName || call.phoneNumber}? (Reversible: transcript & CRM links are preserved and can be restored anytime.)`;
    if (!window.confirm(msg)) return;
    setBusy(true);
    try {
      const action = isArchived ? 'restore' : 'archive';
      const res = await fetch(`/api/voice/calls/${call.id}/${action}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-Requested-With': 'OpenWA-Dashboard' },
      });
      if (res.ok) {
        onActionComplete(isArchived ? 'Call restored.' : 'Call archived (reversible).');
        onRefresh();
      } else {
        const body = await res.json().catch(() => ({}));
        onActionComplete(body.message || `Failed to ${action} call.`);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleTransfer = async () => {
    if (!window.confirm('Transfer this call to a human agent?')) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/voice/calls/${call.id}/transfer`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenWA-Dashboard' },
        body: JSON.stringify({
          targetEmployeeId: 'emp-1',
          targetPhoneE164: '+919999999999',
          reason: 'Customer requested human agent',
        }),
      });
      if (res.ok) {
        onActionComplete('Call transferred to human agent.');
        onRefresh();
      } else {
        onActionComplete('Failed to transfer call.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSimulate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!simText.trim()) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/voice/calls/${call.id}/utterance`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenWA-Dashboard' },
        body: JSON.stringify({ utterance: simText.trim() }),
      });
      if (res.ok) {
        setSimText('');
        onRefresh();
      }
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        background: 'rgba(15, 23, 42, 0.55)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
        zIndex: 99999,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 920,
          maxWidth: '96vw',
          maxHeight: '90vh',
          background: '#fff',
          borderRadius: 14,
          boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* Modal Header */}
        <div
          style={{
            padding: '16px 22px',
            borderBottom: '1px solid #e2e8f0',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            background: '#f8fafc',
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <h2 style={{ margin: 0, fontSize: 18, color: '#0f172a' }}>
                {call.customerName || 'Unknown Caller'}
              </h2>
              <span
                style={{
                  padding: '2px 10px',
                  borderRadius: 999,
                  fontSize: 12,
                  fontWeight: 600,
                  background: isLive ? '#dcfce7' : '#f1f5f9',
                  color: isLive ? '#15803d' : '#475569',
                  textTransform: 'capitalize',
                }}
              >
                {call.status.replace(/_/g, ' ')}
              </span>
              {call.archivedAt && (
                <span style={{ padding: '2px 8px', borderRadius: 999, fontSize: 11, fontWeight: 600, background: '#fef3c7', color: '#92400e' }}>
                  Archived
                </span>
              )}
            </div>
            <div style={{ fontSize: 13, color: '#64748b', marginTop: 2 }}>
              {call.phoneNumber} • {call.direction.toUpperCase()} • {call.language?.toUpperCase() || 'N/A'} •{' '}
              {call.durationSeconds || 0}s
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              onClick={onRefresh}
              disabled={busy}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '6px 12px',
                borderRadius: 6,
                border: '1px solid #cbd5e1',
                background: '#fff',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <RefreshCw size={13} />
              Refresh
            </button>
            {call.crmContactId && (
              <a
                href={`/crm/contacts?id=${call.crmContactId}`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '6px 12px',
                  borderRadius: 6,
                  border: '1px solid #bfdbfe',
                  background: '#eff6ff',
                  color: '#1d4ed8',
                  fontSize: 12,
                  fontWeight: 600,
                  textDecoration: 'none',
                }}
              >
                <ExternalLink size={13} />
                CRM Profile
              </a>
            )}
            {isLive && canWrite && (
              <>
                <button
                  onClick={() => void handleTransfer()}
                  disabled={busy}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '6px 12px',
                    borderRadius: 6,
                    border: '1px solid #d8b4fe',
                    background: '#faf5ff',
                    color: '#7e22ce',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <PhoneForwarded size={13} />
                  Transfer
                </button>
                <button
                  onClick={() => void handleEndCall()}
                  disabled={busy}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '6px 12px',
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
                  End Call
                </button>
              </>
            )}
            {canWrite && (
              <>
                <button
                  type="button"
                  onClick={() => setEditOpen((v) => !v)}
                  disabled={busy}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '6px 12px',
                    borderRadius: 6,
                    border: '1px solid #cbd5e1',
                    background: editOpen ? '#eff6ff' : '#fff',
                    color: '#1e293b',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {editOpen ? 'Cancel Edit' : 'Edit Metadata'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleArchiveToggle()}
                  disabled={busy}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '6px 12px',
                    borderRadius: 6,
                    border: call.archivedAt ? '1px solid #bbf7d0' : '1px solid #fde68a',
                    background: call.archivedAt ? '#f0fdf4' : '#fffbeb',
                    color: call.archivedAt ? '#166534' : '#92400e',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {call.archivedAt ? 'Restore' : 'Archive'}
                </button>
              </>
            )}
            <button
              onClick={onClose}
              style={{
                padding: '6px 10px',
                borderRadius: 6,
                border: '1px solid #cbd5e1',
                background: '#fff',
                cursor: 'pointer',
              }}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div style={{ padding: 20, overflowY: 'auto', display: 'grid', gap: 16 }}>
          {/* Stage Progress */}
          <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: 12 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: '#475569', marginBottom: 8 }}>
              Conversation Stage: <span style={{ color: '#0f172a', textTransform: 'capitalize' }}>{(call.conversationStage || 'greeting').replace(/_/g, ' ')}</span>
            </div>
            <div style={{ display: 'flex', gap: 4 }}>
              {STAGES.map((st, idx) => (
                <div
                  key={st}
                  title={st}
                  style={{
                    flex: 1,
                    height: 6,
                    borderRadius: 999,
                    background: idx <= currentStageIdx ? '#2563eb' : '#e2e8f0',
                  }}
                />
              ))}
            </div>
          </div>

          {/* 2-Column Info Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
            {/* A. Customer Info */}
            <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: 14 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#0f172a', marginBottom: 8 }}>
                Customer Information
              </div>
              <div style={{ fontSize: 12, display: 'grid', gap: 5, color: '#334155' }}>
                <div><strong>Name:</strong> {call.customerName || crmContact?.name || 'Unknown Caller'}</div>
                <div><strong>Phone:</strong> {call.phoneNumber}</div>
                <div><strong>CRM Contact ID:</strong> {call.crmContactId || 'Not Linked'}</div>
                <div><strong>Lead Status:</strong> {crmContact?.leadStatus || 'N/A'}</div>
                <div><strong>Source:</strong> {crmContact?.source || 'N/A'}</div>
                <div><strong>Assigned Employee:</strong> {call.assignedEmployeeId || crmContact?.assignedAgentId || crmContact?.assignedEmployeeId || 'Unassigned'}</div>
                <div>
                  <strong>CRM Sync:</strong>{' '}
                  {call.intelligenceData?.crmSync?.status === 'failed'
                    ? `Failed (${call.intelligenceData.crmSync.lastError || 'Retry exhausted'})`
                    : call.intelligenceData?.crmSync?.status === 'pending'
                      ? 'Pending'
                      : call.intelligenceData?.crmSync?.status === 'synced'
                        ? 'Synced'
                        : call.crmContactId
                          ? 'Linked'
                          : 'Not Synced'}
                </div>
              </div>
            </div>

            {/* B. Call Info */}
            <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: 14 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#0f172a', marginBottom: 8 }}>
                Call Information
              </div>
              <div style={{ fontSize: 12, display: 'grid', gap: 5, color: '#334155' }}>
                <div><strong>Call ID:</strong> <span style={{ fontFamily: 'monospace' }}>{call.id.slice(0, 12)}...</span></div>
                <div><strong>Provider SID:</strong> <span style={{ fontFamily: 'monospace' }}>{call.providerCallId || 'N/A'}</span></div>
                <div><strong>Provider:</strong> {call.provider?.toUpperCase()}</div>
                <div><strong>Started:</strong> {formatDateTime(call.startedAt || call.createdAt)}</div>
                <div><strong>Answered:</strong> {formatDateTime(call.answeredAt)}</div>
                <div><strong>Ended:</strong> {formatDateTime(call.endedAt)}</div>
                <div><strong>Result:</strong> {call.outcome || call.status}</div>
              </div>
            </div>

            {/* C. AI Agent & Quality */}
            <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: 14 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#0f172a', marginBottom: 8 }}>
                AI Agent &amp; Performance
              </div>
              <div style={{ fontSize: 12, display: 'grid', gap: 5, color: '#334155' }}>
                <div><strong>Agent Name:</strong> {agentName || 'Jainam AI'}</div>
                <div><strong>LiveKit:</strong> {providerStatus?.livekit ? 'Connected' : 'Not Configured'}</div>
                <div><strong>Gemini AI:</strong> {providerStatus?.gemini ? 'Connected' : 'Disconnected'}</div>
                <div><strong>Sarvam AI:</strong> {providerStatus?.sarvam ? 'Connected' : 'Disconnected'}</div>
                <div><strong>Twilio:</strong> {providerStatus?.twilio ? 'Connected' : 'Disconnected'}</div>
                <div><strong>Language:</strong> {call.language?.toUpperCase() || 'N/A'}</div>
                <div><strong>Turn Count:</strong> {transcripts.length}</div>
                <div>
                  <strong>Recording:</strong>{' '}
                  {call.recordingUrl ? 'Recorded' : call.recordingConsent && isLive ? 'Active' : 'Not Recorded'}
                </div>
                <div>
                  <strong>Human Handover:</strong>{' '}
                  {call.status === 'transferring'
                    ? 'Transferring'
                    : call.status === 'transferred'
                      ? `Handed Over${call.transferReason ? ` (${call.transferReason})` : ''}`
                      : 'AI Managed'}
                </div>
                {call.recordingUrl && (
                  <div style={{ marginTop: 6 }}>
                    <audio controls preload="none" src={call.recordingUrl} style={{ width: '100%', height: 32 }} />
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Tags Section (Call Tags & CRM Contact Tags — separate from DND) */}
          {editOpen && canWrite && (
            <form
              onSubmit={(e) => void handleSaveMetadata(e)}
              style={{ border: '1px solid #bfdbfe', background: '#f8fafc', borderRadius: 10, padding: 14, display: 'grid', gap: 10 }}
            >
              <div style={{ fontSize: 13, fontWeight: 700, color: '#0f172a' }}>
                Edit Call Metadata (Original transcripts remain immutable)
              </div>
              {editError && (
                <div style={{ padding: 8, borderRadius: 6, background: '#fef2f2', color: '#b91c1c', fontSize: 12 }}>
                  {editError}
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
                <label style={{ fontSize: 12, fontWeight: 600, color: '#334155' }}>
                  Outcome
                  <select
                    value={editOutcome}
                    onChange={(e) => setEditOutcome(e.target.value)}
                    style={{ width: '100%', padding: 7, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff' }}
                  >
                    <option value="">-- Keep Unset / No Change --</option>
                    <option value="Interested – requirement identified">Interested – requirement identified</option>
                    <option value="Founder / Director discussion requested">Founder / Director discussion requested</option>
                    <option value="Callback requested">Callback requested</option>
                    <option value="WhatsApp follow-up requested">WhatsApp follow-up requested</option>
                    <option value="Busy – follow-up needed">Busy – follow-up needed</option>
                    <option value="Call ended by customer">Call ended by customer</option>
                    <option value="Not interested">Not interested</option>
                    <option value="No requirement currently">No requirement currently</option>
                    <option value="DND / Opt-out requested">DND / Opt-out requested</option>
                    <option value="qualified">qualified</option>
                  </select>
                </label>
                <label style={{ fontSize: 12, fontWeight: 600, color: '#334155' }}>
                  Assigned Agent ID
                  <input
                    type="text"
                    maxLength={36}
                    value={editAgentId}
                    onChange={(e) => setEditAgentId(e.target.value)}
                    placeholder="e.g. emp-priya"
                    style={{ width: '100%', padding: 7, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                  />
                </label>
              </div>
              <label style={{ fontSize: 12, fontWeight: 600, color: '#334155' }}>
                Requirement Summary
                <textarea
                  rows={2}
                  maxLength={2000}
                  value={editSummary}
                  onChange={(e) => setEditSummary(e.target.value)}
                  style={{ width: '100%', padding: 7, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                />
              </label>
              <label style={{ fontSize: 12, fontWeight: 600, color: '#334155' }}>
                Internal Employee Notes
                <textarea
                  rows={2}
                  maxLength={2000}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  style={{ width: '100%', padding: 7, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                />
              </label>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setEditOpen(false)}
                  style={{ padding: '7px 14px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  style={{ padding: '7px 14px', borderRadius: 6, border: 'none', background: '#2563eb', color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                >
                  {busy ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          )}
          <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: 14, display: 'grid', gap: 12 }}>
            <RecordTagEditor
              title="Call Tags"
              endpointBase={`/api/voice/calls/${call.id}/tags`}
              tags={data.tags || []}
              availableTags={availableTags}
              onUpdated={(_, createdNew) => {
                if (createdNew) onTagsChanged?.();
                onRefresh();
              }}
              onNotify={onActionComplete}
            />
            {crmContact?.id && (
              <div style={{ borderTop: '1px solid #f1f5f9', paddingTop: 10 }}>
                <RecordTagEditor
                  title="CRM Contact Tags"
                  endpointBase={`/api/voice/contacts/${crmContact.id}/tags`}
                  tags={data.contactTags || []}
                  availableTags={availableTags}
                  onUpdated={(_, createdNew) => {
                    if (createdNew) onTagsChanged?.();
                    onRefresh();
                  }}
                  onNotify={onActionComplete}
                />
              </div>
            )}
          </div>

          {/* D. Travel Requirements */}
          <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: 14 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: '#0f172a', marginBottom: 8 }}>
              Extracted Travel Requirements
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8, fontSize: 12, color: '#334155' }}>
              <div><strong>Destination:</strong> {valOrNotProvided(req.destination)}</div>
              <div><strong>Departure City:</strong> {valOrNotProvided(req.departureCity)}</div>
              <div><strong>Travel Date:</strong> {valOrNotProvided(req.travelDate || req.travelStartDate)}</div>
              <div>
                <strong>Flexible Date:</strong>{' '}
                {req.flexibleDate === true ? 'Yes (Flexible)' : req.flexibleDate === false ? 'Exact Date' : 'Not Provided'}
              </div>
              <div><strong>Return Date:</strong> {valOrNotProvided(req.returnDate)}</div>
              <div><strong>Days:</strong> {valOrNotProvided(req.days || req.duration)}</div>
              <div><strong>Adults:</strong> {valOrNotProvided(req.adults)}</div>
              <div><strong>Children:</strong> {valOrNotProvided(req.children)}</div>
              <div><strong>Travellers:</strong> {valOrNotProvided(req.totalTravellers || req.travellers || req.pax)}</div>
              <div><strong>Rooms:</strong> {valOrNotProvided(req.rooms)}</div>
              <div><strong>Trip Type:</strong> {valOrNotProvided(req.tripType || req.category)}</div>
              <div>
                <strong>Budget:</strong>{' '}
                {req.budget !== null && req.budget !== undefined && req.budget !== ''
                  ? `${req.budgetCurrency || 'INR'} ${Number(req.budget).toLocaleString()}${req.budgetType ? ` (${String(req.budgetType).replace('_', ' ')})` : ''}`
                  : 'Not Provided'}
              </div>
              <div><strong>Hotel Category:</strong> {valOrNotProvided(req.hotelCategory || req.hotelPreference)}</div>
              <div><strong>Hotel Name:</strong> {valOrNotProvided(req.hotelName)}</div>
              <div><strong>Transport:</strong> {valOrNotProvided(req.transportPreference)}</div>
              <div><strong>Flights:</strong> {valOrNotProvided(req.flightRequirements)}</div>
              <div><strong>Special Requests:</strong> {valOrNotProvided(req.specialRequests)}</div>
              <div>
                <strong>Callback Date/Time:</strong>{' '}
                {valOrNotProvided(
                  [req.callbackDate, req.callbackTime, !req.callbackDate && !req.callbackTime ? req.callbackPreference : '']
                    .filter(Boolean)
                    .join(' '),
                )}
              </div>
            </div>
            {Array.isArray(call.intelligenceData?.sttAudit) && call.intelligenceData.sttAudit.length > 0 && (
              <div style={{ marginTop: 8, fontSize: 11, color: '#475569', display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                <span>
                  <strong>Latest STT Engine:</strong>{' '}
                  {call.intelligenceData.sttAudit[call.intelligenceData.sttAudit.length - 1].sttProvider || 'twilio_gather'}{' '}
                  ({call.intelligenceData.sttAudit[call.intelligenceData.sttAudit.length - 1].sttModel || 'default'})
                </span>
                {typeof call.intelligenceData.sttAudit[call.intelligenceData.sttAudit.length - 1].processingLatencyMs ===
                  'number' && (
                  <span>
                    <strong>STT Latency:</strong>{' '}
                    {call.intelligenceData.sttAudit[call.intelligenceData.sttAudit.length - 1].processingLatencyMs} ms
                  </span>
                )}
                {call.intelligenceData.sttAudit[call.intelligenceData.sttAudit.length - 1].providerRequestId && (
                  <span>
                    <strong>Request ID:</strong>{' '}
                    {call.intelligenceData.sttAudit[call.intelligenceData.sttAudit.length - 1].providerRequestId}
                  </span>
                )}
              </div>
            )}
            {Array.isArray(call.intelligenceData?.sttAudit) &&
              call.intelligenceData.sttAudit.some((entry) => entry.needsClarification) && (
                <div
                  style={{
                    marginTop: 10,
                    padding: '6px 10px',
                    borderRadius: 6,
                    background: '#fffbeb',
                    border: '1px solid #fde68a',
                    fontSize: 11,
                    color: '#92400e',
                  }}
                >
                  <strong>Speech Clarification Logged:</strong>{' '}
                  {call.intelligenceData.sttAudit
                    .filter((entry) => entry.needsClarification)
                    .map((entry) => {
                      const phrases = (entry.uncertainEntities || [])
                        .map((u) => `"${u.rawPhrase || ''}"`)
                        .filter(Boolean)
                        .join(', ');
                      const confText =
                        entry.confidenceAvailable && typeof entry.confidence === 'number'
                          ? ` (confidence ${(entry.confidence * 100).toFixed(0)}%)`
                          : ' (confidence n/a)';
                      return `${phrases || `"${entry.rawSttText || ''}"`}${confText}`;
                    })
                    .join(' | ')}
                </div>
              )}
          </div>

          {/* Live Conversation Transcript */}
          <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: 14, background: '#f8fafc' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 700, color: '#0f172a' }}>
                <MessageSquare size={15} />
                Conversation Transcript ({transcripts.length})
              </div>
              <span style={{ fontSize: 11, color: '#64748b' }}>
                {isLive ? 'Auto-updating every 3s' : 'Final saved transcript'}
              </span>
            </div>

            <div style={{ maxHeight: 260, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8, paddingRight: 4 }}>
              {transcripts.length === 0 ? (
                <div style={{ fontSize: 12, color: '#64748b', textAlign: 'center', padding: 20 }}>
                  No conversation messages recorded yet.
                </div>
              ) : (
                transcripts.map((t) => {
                  const isCustomer = t.speaker === 'customer';
                  return (
                    <div
                      key={t.id}
                      style={{
                        alignSelf: isCustomer ? 'flex-start' : 'flex-end',
                        maxWidth: '80%',
                        padding: '8px 12px',
                        borderRadius: 10,
                        background: isCustomer ? '#fff' : '#eff6ff',
                        border: `1px solid ${isCustomer ? '#e2e8f0' : '#bfdbfe'}`,
                        fontSize: 13,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: '#64748b', marginBottom: 3 }}>
                        {isCustomer ? <User size={12} /> : <Bot size={12} color="#2563eb" />}
                        <strong>{isCustomer ? 'Customer' : 'AI Agent'}</strong>
                        <span>• {new Date(t.createdAt).toLocaleTimeString()}</span>
                        {t.language && <span>• {t.language.toUpperCase()}</span>}
                      </div>
                      <div style={{ color: '#0f172a', lineHeight: 1.4 }}>{t.text}</div>
                    </div>
                  );
                })
              )}
              <div ref={transcriptEndRef} />
            </div>

            {isLive && (
              <form onSubmit={handleSimulate} style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                <input
                  type="text"
                  placeholder="Test customer message (e.g. Dubai 5 days under 50k)..."
                  value={simText}
                  onChange={(e) => setSimText(e.target.value)}
                  style={{ flex: 1, padding: '8px 12px', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 12 }}
                />
                <button
                  type="submit"
                  disabled={busy}
                  style={{
                    padding: '8px 14px',
                    borderRadius: 6,
                    background: '#2563eb',
                    color: '#fff',
                    border: 'none',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Send
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};
