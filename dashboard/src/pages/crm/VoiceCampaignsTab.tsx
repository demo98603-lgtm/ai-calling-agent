import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Eye,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { RecordTagEditor, TagBadgeList, TagFilterBar, useVoiceRolePermissions, type VoiceTagItem } from './VoiceTagManager';

export interface VoiceCampaignItem {
  id: string;
  name: string;
  description?: string | null;
  objective?: string;
  campaignType?: string;
  segment: string;
  status: 'draft' | 'scheduled' | 'running' | 'paused' | 'completed' | 'cancelled' | 'failed';
  scheduleAt?: string | null;
  maxRetries: number;
  retryDelayMinutes?: number;
  targetContactIds?: string[];
  completedCount: number;
  answeredCount: number;
  qualifiedCount: number;
  failedCount?: number;
  activityLog?: Array<{ action: string; at: string; details?: string }>;
  tags?: VoiceTagItem[];
  createdAt?: string;
}

interface VoiceCampaignsTabProps {
  campaigns: VoiceCampaignItem[];
  availableTags?: VoiceTagItem[];
  onTagsChanged?: () => void;
  onRefresh: () => void;
  onStatusMessage: (msg: string) => void;
}

const STATUS_STYLE: Record<string, { bg: string; color: string; border: string }> = {
  draft: { bg: '#f1f5f9', color: '#475569', border: '#cbd5e1' },
  scheduled: { bg: '#eff6ff', color: '#1d4ed8', border: '#bfdbfe' },
  running: { bg: '#dcfce7', color: '#15803d', border: '#86efac' },
  paused: { bg: '#fef3c7', color: '#b45309', border: '#fde68a' },
  completed: { bg: '#ecfdf5', color: '#047857', border: '#a7f3d0' },
  cancelled: { bg: '#f1f5f9', color: '#64748b', border: '#cbd5e1' },
  failed: { bg: '#fef2f2', color: '#b91c1c', border: '#fecaca' },
};

export const VoiceCampaignsTab: React.FC<VoiceCampaignsTabProps> = ({
  campaigns,
  availableTags = [],
  onTagsChanged,
  onRefresh,
  onStatusMessage,
}) => {
  const { canWrite, isAdmin } = useVoiceRolePermissions();
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [tagMatchMode, setTagMatchMode] = useState<'any' | 'all'>('any');
  const [showWizard, setShowWizard] = useState(false);
  const [wizardStep, setWizardStep] = useState<1 | 2 | 3>(1);
  const [detailsCampaign, setDetailsCampaign] = useState<{
    campaign: VoiceCampaignItem;
    calls: Array<{ id: string; phoneNumber: string; customerName?: string; status: string; durationSeconds: number }>;
  } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editCampaign, setEditCampaign] = useState<VoiceCampaignItem | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editObjective, setEditObjective] = useState('');
  const [editSegment, setEditSegment] = useState('all_leads');
  const [editMaxRetries, setEditMaxRetries] = useState(2);
  const [editRetryDelay, setEditRetryDelay] = useState(60);
  const [editScheduleAt, setEditScheduleAt] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const openEditModal = (c: VoiceCampaignItem) => {
    setEditCampaign(c);
    setEditName(c.name || '');
    setEditDesc(c.description || '');
    setEditObjective(c.objective || 'Lead Qualification');
    setEditSegment(c.segment || 'all_leads');
    setEditMaxRetries(typeof c.maxRetries === 'number' ? c.maxRetries : 2);
    setEditRetryDelay(typeof c.retryDelayMinutes === 'number' ? c.retryDelayMinutes : 60);
    setEditScheduleAt(c.scheduleAt ? String(c.scheduleAt).slice(0, 16) : '');
    setEditError(null);
  };

  const handleSaveCampaignEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editCampaign || editSaving) return;
    if (editName.trim().length < 2) {
      setEditError('Campaign name must be at least 2 characters.');
      return;
    }
    setEditSaving(true);
    setEditError(null);
    try {
      const payload: Record<string, unknown> = {
        name: editName.trim(),
        description: editDesc.trim() || null,
        objective: editObjective.trim(),
      };
      if (editCampaign.status !== 'running') {
        payload.segment = editSegment;
        payload.maxRetries = editMaxRetries;
        payload.retryDelayMinutes = editRetryDelay;
        payload.scheduleAt = editScheduleAt ? new Date(editScheduleAt).toISOString() : null;
      }
      const res = await fetch(`/api/voice/campaigns/${editCampaign.id}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenWA-Dashboard' },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setEditError(Array.isArray(body.message) ? body.message.join(', ') : body.message || 'Failed to update campaign.');
        return;
      }
      setEditCampaign(null);
      onStatusMessage('Campaign updated.');
      onRefresh();
    } catch {
      setEditError('Failed to update campaign.');
    } finally {
      setEditSaving(false);
    }
  };

  // Wizard form state
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [objective, setObjective] = useState('Lead Qualification');
  const [campaignType, setCampaignType] = useState('One-Time Campaign');
  const [segment, setSegment] = useState('qualified_leads');
  const [maxRetries, setMaxRetries] = useState(2);
  const [retryDelayMinutes, setRetryDelayMinutes] = useState(60);
  const [scheduleAt, setScheduleAt] = useState('');
  const [introScript, setIntroScript] = useState('');
  const [nameError, setNameError] = useState('');

  const goToNextWizardStep = () => {
    if (wizardStep === 1) {
      if (!name.trim()) {
        setNameError('Campaign name is required.');
        return;
      }
      setNameError('');
    }
    setWizardStep((s) => ((s + 1) as 1 | 2 | 3));
  };

  const kpis = useMemo(() => {
    let active = 0;
    let scheduled = 0;
    let completed = 0;
    let answered = 0;
    let qualified = 0;
    let failed = 0;
    for (const c of campaigns) {
      if (c.status === 'running') active++;
      else if (c.status === 'scheduled') scheduled++;
      else if (c.status === 'completed') completed++;
      answered += c.answeredCount || 0;
      qualified += c.qualifiedCount || 0;
      failed += c.failedCount || 0;
    }
    return { total: campaigns.length, active, scheduled, completed, answered, qualified, failed };
  }, [campaigns]);

  const filtered = useMemo(() => {
    return campaigns.filter((c) => {
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;
      if (search.trim() && !c.name.toLowerCase().includes(search.trim().toLowerCase())) return false;
      if (selectedTagIds.length > 0) {
        const cTagIds = new Set((c.tags || []).map((t) => t.id));
        const ok =
          tagMatchMode === 'all'
            ? selectedTagIds.every((id) => cTagIds.has(id))
            : selectedTagIds.some((id) => cTagIds.has(id));
        if (!ok) return false;
      }
      return true;
    });
  }, [campaigns, statusFilter, search, selectedTagIds, tagMatchMode]);

  const handleAction = async (id: string, action: 'launch' | 'pause' | 'resume' | 'cancel' | 'delete') => {
    const confirmMsg: Record<string, string> = {
      launch: 'Launch this campaign now and initiate outbound AI calls?',
      pause: 'Pause this running campaign?',
      resume: 'Resume this paused campaign?',
      cancel: 'Cancel this campaign? No further calls will be placed.',
      delete: 'Delete this campaign draft permanently?',
    };
    if (!window.confirm(confirmMsg[action])) return;
    setBusyId(id);
    try {
      const res = await fetch(`/api/voice/campaigns/${id}/${action}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-Requested-With': 'OpenWA-Dashboard' },
      });
      if (res.ok) {
        onStatusMessage(`Campaign ${action}ed successfully.`);
        onRefresh();
      } else {
        const err = await res.json().catch(() => ({}));
        onStatusMessage(err.message || `Failed to ${action} campaign.`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const openDetails = async (id: string) => {
    const res = await fetch(`/api/voice/campaigns/${id}`);
    if (res.ok) {
      setDetailsCampaign(await res.json());
    }
  };

  const handleCreateCampaign = async (mode: 'draft' | 'scheduled') => {
    if (!name.trim()) {
      onStatusMessage('Campaign name is required.');
      return;
    }
    const res = await fetch('/api/voice/campaigns', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenWA-Dashboard' },
      body: JSON.stringify({
        name: name.trim(),
        description: description.trim() || null,
        objective,
        campaignType,
        segment,
        status: mode,
        scheduleAt: mode === 'scheduled' && scheduleAt ? new Date(scheduleAt).toISOString() : null,
        maxRetries,
        retryDelayMinutes,
        scriptConfig: introScript.trim() ? { intro: introScript.trim() } : null,
      }),
    });
    if (res.ok) {
      setShowWizard(false);
      setWizardStep(1);
      setName('');
      setDescription('');
      setIntroScript('');
      onStatusMessage(`Campaign ${mode === 'scheduled' ? 'scheduled' : 'saved as draft'}.`);
      onRefresh();
    } else {
      onStatusMessage('Failed to create campaign.');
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
          <h2 style={{ margin: 0, fontSize: 20, color: '#0f172a', fontWeight: 700 }}>
            AI Voice Campaign Manager
          </h2>
          <div style={{ fontSize: 13, color: '#64748b', marginTop: 2 }}>
            Create, launch and manage intelligent multilingual outbound calling campaigns.
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            onClick={onRefresh}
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
          {canWrite && (
            <button
              onClick={() => setShowWizard(true)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '8px 16px',
                borderRadius: 8,
                border: 'none',
                background: '#2563eb',
                color: '#fff',
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <Plus size={15} />
              Create Campaign
            </button>
          )}
        </div>
      </div>

      {/* KPI Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 12 }}>
        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: 14 }}>
          <div style={{ fontSize: 12, color: '#64748b' }}>Total Campaigns</div>
          <div style={{ fontSize: 22, fontWeight: 700, color: '#0f172a', marginTop: 4 }}>{kpis.total}</div>
        </div>
        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: 14 }}>
          <div style={{ fontSize: 12, color: '#64748b' }}>Active</div>
          <div style={{ fontSize: 22, fontWeight: 700, color: '#15803d', marginTop: 4 }}>{kpis.active}</div>
        </div>
        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: 14 }}>
          <div style={{ fontSize: 12, color: '#64748b' }}>Scheduled</div>
          <div style={{ fontSize: 22, fontWeight: 700, color: '#1d4ed8', marginTop: 4 }}>{kpis.scheduled}</div>
        </div>
        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: 14 }}>
          <div style={{ fontSize: 12, color: '#64748b' }}>Answered Calls</div>
          <div style={{ fontSize: 22, fontWeight: 700, color: '#047857', marginTop: 4 }}>{kpis.answered}</div>
        </div>
        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: 14 }}>
          <div style={{ fontSize: 12, color: '#64748b' }}>Qualified Leads</div>
          <div style={{ fontSize: 22, fontWeight: 700, color: '#7e22ce', marginTop: 4 }}>{kpis.qualified}</div>
        </div>
        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: 14 }}>
          <div style={{ fontSize: 12, color: '#64748b' }}>Failed Calls</div>
          <div style={{ fontSize: 22, fontWeight: 700, color: '#b91c1c', marginTop: 4 }}>{kpis.failed}</div>
        </div>
      </div>

      {/* Filters */}
      <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 12, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <input
          type="text"
          placeholder="Search campaigns..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ flex: '1 1 220px', padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
        >
          <option value="all">All Statuses</option>
          <option value="draft">Draft</option>
          <option value="scheduled">Scheduled</option>
          <option value="running">Running</option>
          <option value="paused">Paused</option>
          <option value="completed">Completed</option>
          <option value="cancelled">Cancelled</option>
        </select>
        <TagFilterBar
          availableTags={availableTags}
          selectedTagIds={selectedTagIds}
          matchMode={tagMatchMode}
          onChangeTags={setSelectedTagIds}
          onChangeMatchMode={setTagMatchMode}
        />
      </div>

      {/* Table */}
      <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr style={{ background: '#f8fafc', textAlign: 'left', color: '#475569', borderBottom: '1px solid #e2e8f0' }}>
              <th style={{ padding: '12px 14px' }}>Campaign Name</th>
              <th style={{ padding: '12px 14px' }}>Objective</th>
              <th style={{ padding: '12px 14px' }}>Segment</th>
              <th style={{ padding: '12px 14px' }}>Tags</th>
              <th style={{ padding: '12px 14px' }}>Answered</th>
              <th style={{ padding: '12px 14px' }}>Qualified</th>
              <th style={{ padding: '12px 14px' }}>Status</th>
              <th style={{ padding: '12px 14px' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={8} style={{ padding: 32, textAlign: 'center', color: '#64748b' }}>
                  No campaigns found. Click &ldquo;Create Campaign&rdquo; to get started.
                </td>
              </tr>
            ) : (
              filtered.map((c) => {
                const st = STATUS_STYLE[c.status] || STATUS_STYLE.draft;
                return (
                  <tr key={c.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={{ padding: '12px 14px', fontWeight: 600, color: '#0f172a' }}>{c.name}</td>
                    <td style={{ padding: '12px 14px', color: '#334155' }}>{c.objective || 'Lead Qualification'}</td>
                    <td style={{ padding: '12px 14px', color: '#475569' }}>{c.segment}</td>
                    <td style={{ padding: '12px 14px' }}>
                      <TagBadgeList tags={c.tags} maxVisible={2} />
                    </td>
                    <td style={{ padding: '12px 14px' }}>{c.answeredCount || 0}</td>
                    <td style={{ padding: '12px 14px' }}>{c.qualifiedCount || 0}</td>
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
                        {c.status}
                      </span>
                    </td>
                    <td style={{ padding: '12px 14px' }}>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          onClick={() => void openDetails(c.id)}
                          style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', fontSize: 12, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                        >
                          <Eye size={12} /> Details
                        </button>
                        {canWrite && c.status !== 'completed' && c.status !== 'cancelled' && (
                          <button
                            type="button"
                            disabled={busyId === c.id}
                            onClick={() => openEditModal(c)}
                            style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid #bfdbfe', background: '#eff6ff', color: '#1d4ed8', fontSize: 12, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                          >
                            Edit
                          </button>
                        )}
                        {canWrite && (c.status === 'draft' || c.status === 'scheduled') && (
                          <button
                            disabled={busyId === c.id}
                            onClick={() => void handleAction(c.id, 'launch')}
                            style={{ padding: '4px 8px', borderRadius: 6, border: 'none', background: '#16a34a', color: '#fff', fontSize: 12, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                          >
                            <Rocket size={12} /> Launch
                          </button>
                        )}
                        {canWrite && c.status === 'running' && (
                          <button
                            disabled={busyId === c.id}
                            onClick={() => void handleAction(c.id, 'pause')}
                            style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid #fde68a', background: '#fef3c7', color: '#b45309', fontSize: 12, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                          >
                            <Pause size={12} /> Pause
                          </button>
                        )}
                        {canWrite && c.status === 'paused' && (
                          <button
                            disabled={busyId === c.id}
                            onClick={() => void handleAction(c.id, 'resume')}
                            style={{ padding: '4px 8px', borderRadius: 6, border: 'none', background: '#2563eb', color: '#fff', fontSize: 12, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                          >
                            <Play size={12} /> Resume
                          </button>
                        )}
                        {canWrite && (c.status === 'running' || c.status === 'paused' || c.status === 'scheduled') && (
                          <button
                            disabled={busyId === c.id}
                            onClick={() => void handleAction(c.id, 'cancel')}
                            style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid #fecaca', background: '#fef2f2', color: '#b91c1c', fontSize: 12, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                          >
                            <XCircle size={12} /> Cancel
                          </button>
                        )}
                        {isAdmin && c.status !== 'running' && (
                          <button
                            disabled={busyId === c.id}
                            onClick={() => void handleAction(c.id, 'delete')}
                            style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid #e2e8f0', background: '#fff', color: '#64748b', fontSize: 12, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                          >
                            <Trash2 size={12} />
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

      {/* Create Campaign Wizard Modal */}
      {showWizard &&
        createPortal(
          <div
            onClick={() => setShowWizard(false)}
            style={{
              position: 'fixed',
              inset: 0,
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
                width: 640,
                maxWidth: '95vw',
                background: '#fff',
                borderRadius: 14,
                padding: 22,
                boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)',
                display: 'grid',
                gap: 14,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ margin: 0, fontSize: 18 }}>Create AI Voice Campaign (Step {wizardStep}/3)</h3>
                <button onClick={() => setShowWizard(false)} style={{ border: 'none', background: 'transparent', cursor: 'pointer' }}>
                  <X size={18} />
                </button>
              </div>

              {wizardStep === 1 && (
                <>
                  <label style={{ fontSize: 13, fontWeight: 600 }}>
                    Campaign Name *
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => {
                        setName(e.target.value);
                        if (e.target.value.trim()) setNameError('');
                      }}
                      placeholder="e.g. Dubai Summer Holiday Follow-up"
                      aria-invalid={Boolean(nameError)}
                      style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: `1px solid ${nameError ? '#dc2626' : '#cbd5e1'}`, boxSizing: 'border-box' }}
                    />
                    {nameError && <div role="alert" style={{ color: '#b91c1c', marginTop: 4, fontSize: 12 }}>{nameError}</div>}
                  </label>
                  <label style={{ fontSize: 13, fontWeight: 600 }}>
                    Objective
                    <select value={objective} onChange={(e) => setObjective(e.target.value)} style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1' }}>
                      <option>New Travel Enquiry</option>
                      <option>Holiday Package Promotion</option>
                      <option>Lead Qualification</option>
                      <option>Follow-up Calling</option>
                      <option>Booking Confirmation</option>
                      <option>Customer Feedback</option>
                    </select>
                  </label>
                  <label style={{ fontSize: 13, fontWeight: 600 }}>
                    Campaign Type
                    <select value={campaignType} onChange={(e) => setCampaignType(e.target.value)} style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1' }}>
                      <option>One-Time Campaign</option>
                      <option>Scheduled Campaign</option>
                      <option>Follow-up Campaign</option>
                    </select>
                  </label>
                  <label style={{ fontSize: 13, fontWeight: 600 }}>
                    Description
                    <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }} />
                  </label>
                </>
              )}

              {wizardStep === 2 && (
                <>
                  <label style={{ fontSize: 13, fontWeight: 600 }}>
                    Target CRM Segment
                    <select value={segment} onChange={(e) => setSegment(e.target.value)} style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1' }}>
                      <option value="all_leads">All Eligible Leads</option>
                      <option value="new_leads">New Leads</option>
                      <option value="interested_leads">Interested Leads</option>
                      <option value="qualified_leads">Qualified Leads</option>
                      <option value="follow_up_due">Follow-up Due</option>
                    </select>
                  </label>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    <label style={{ fontSize: 13, fontWeight: 600 }}>
                      Max Retries
                      <input type="number" min={0} max={5} value={maxRetries} onChange={(e) => setMaxRetries(Number(e.target.value))} style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }} />
                    </label>
                    <label style={{ fontSize: 13, fontWeight: 600 }}>
                      Retry Delay (minutes)
                      <input type="number" min={5} max={1440} value={retryDelayMinutes} onChange={(e) => setRetryDelayMinutes(Number(e.target.value))} style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }} />
                    </label>
                  </div>
                  <label style={{ fontSize: 13, fontWeight: 600 }}>
                    Schedule Date &amp; Time (Optional)
                    <input type="datetime-local" value={scheduleAt} onChange={(e) => setScheduleAt(e.target.value)} style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }} />
                  </label>
                </>
              )}

              {wizardStep === 3 && (
                <>
                  <label style={{ fontSize: 13, fontWeight: 600 }}>
                    Campaign Introduction Script (Optional)
                    <textarea
                      rows={3}
                      placeholder="Custom opening line for this campaign..."
                      value={introScript}
                      onChange={(e) => setIntroScript(e.target.value)}
                      style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                    />
                  </label>
                  <div style={{ padding: 12, borderRadius: 8, background: '#f8fafc', border: '1px solid #e2e8f0', fontSize: 12, color: '#334155' }}>
                    <div><strong>Name:</strong> {name || 'N/A'}</div>
                    <div><strong>Objective:</strong> {objective} ({campaignType})</div>
                    <div><strong>Segment:</strong> {segment} | <strong>Retries:</strong> {maxRetries}</div>
                  </div>
                </>
              )}

              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6 }}>
                <button
                  type="button"
                  disabled={wizardStep === 1}
                  onClick={() => setWizardStep((s) => (s > 1 ? ((s - 1) as 1 | 2 | 3) : s))}
                  style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff', cursor: 'pointer' }}
                >
                  Back
                </button>
                <div style={{ display: 'flex', gap: 8 }}>
                  {wizardStep < 3 ? (
                    <button
                      type="button"
                      onClick={goToNextWizardStep}
                      style={{ padding: '8px 16px', borderRadius: 8, border: 'none', background: '#2563eb', color: '#fff', fontWeight: 600, cursor: 'pointer' }}
                    >
                      Next
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleCreateCampaign('draft')}
                        style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff', fontWeight: 600, cursor: 'pointer' }}
                      >
                        Save as Draft
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCreateCampaign('scheduled')}
                        style={{ padding: '8px 16px', borderRadius: 8, border: 'none', background: '#2563eb', color: '#fff', fontWeight: 600, cursor: 'pointer' }}
                      >
                        Schedule Campaign
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* Campaign Details Modal */}
      {detailsCampaign &&
        createPortal(
          <div
            onClick={() => setDetailsCampaign(null)}
            style={{
              position: 'fixed',
              inset: 0,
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
                width: 720,
                maxWidth: '95vw',
                maxHeight: '88vh',
                overflowY: 'auto',
                background: '#fff',
                borderRadius: 14,
                padding: 22,
                boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)',
                display: 'grid',
                gap: 14,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #e2e8f0', paddingBottom: 10 }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: 18 }}>{detailsCampaign.campaign.name}</h3>
                  <div style={{ fontSize: 12, color: '#64748b' }}>
                    {detailsCampaign.campaign.objective} • Status: {detailsCampaign.campaign.status}
                  </div>
                </div>
                <button onClick={() => setDetailsCampaign(null)} style={{ border: 'none', background: 'transparent', cursor: 'pointer' }}>
                  <X size={18} />
                </button>
              </div>

              <div style={{ padding: 12, borderRadius: 8, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                <RecordTagEditor
                  title="Campaign Tags"
                  endpointBase={`/api/voice/campaigns/${detailsCampaign.campaign.id}/tags`}
                  tags={detailsCampaign.campaign.tags || []}
                  availableTags={availableTags}
                  onUpdated={(nextTags, createdNew) => {
                    setDetailsCampaign((prev) =>
                      prev ? { ...prev, campaign: { ...prev.campaign, tags: nextTags } } : prev,
                    );
                    if (createdNew) onTagsChanged?.();
                    onRefresh();
                  }}
                  onNotify={onStatusMessage}
                />
              </div>

              <div style={{ fontSize: 13 }}>
                <strong>Linked Calls ({detailsCampaign.calls.length})</strong>
                {detailsCampaign.calls.length === 0 ? (
                  <div style={{ color: '#64748b', marginTop: 6 }}>No calls placed yet for this campaign.</div>
                ) : (
                  <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>
                    {detailsCampaign.calls.map((call) => (
                      <div key={call.id} style={{ padding: 8, borderRadius: 6, background: '#f8fafc', border: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between' }}>
                        <span>{call.customerName || call.phoneNumber}</span>
                        <span>{call.status} • {call.durationSeconds}s</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div style={{ fontSize: 13 }}>
                <strong>Activity Log</strong>
                <div style={{ display: 'grid', gap: 4, marginTop: 6 }}>
                  {(detailsCampaign.campaign.activityLog || []).map((log, i) => (
                    <div key={i} style={{ fontSize: 12, color: '#475569' }}>
                      • <strong>{log.action}</strong> — {new Date(log.at).toLocaleString()}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* Edit Campaign Modal */}
      {editCampaign &&
        createPortal(
          <div
            onClick={() => !editSaving && setEditCampaign(null)}
            style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.55)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 99999, padding: 20 }}
          >
            <form
              onClick={(e) => e.stopPropagation()}
              onSubmit={(e) => void handleSaveCampaignEdit(e)}
              style={{ width: 520, maxWidth: '95vw', background: '#fff', borderRadius: 14, padding: 20, display: 'grid', gap: 12 }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ margin: 0, fontSize: 17 }}>Edit Campaign</h3>
                <button type="button" onClick={() => !editSaving && setEditCampaign(null)} style={{ border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 18 }}>×</button>
              </div>
              {editCampaign.status === 'running' && (
                <div style={{ padding: 8, borderRadius: 6, background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', fontSize: 12 }}>
                  Campaign is running: execution-critical fields (segment, schedule, retries) are locked.
                </div>
              )}
              {editError && (
                <div style={{ padding: 8, borderRadius: 6, background: '#fef2f2', color: '#b91c1c', fontSize: 12 }}>{editError}</div>
              )}
              <label style={{ fontSize: 12, fontWeight: 600 }}>
                Campaign Name *
                <input
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                />
              </label>
              <label style={{ fontSize: 12, fontWeight: 600 }}>
                Description
                <textarea
                  rows={2}
                  value={editDesc}
                  onChange={(e) => setEditDesc(e.target.value)}
                  style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                />
              </label>
              <label style={{ fontSize: 12, fontWeight: 600 }}>
                Objective
                <select value={editObjective} onChange={(e) => setEditObjective(e.target.value)} style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1' }}>
                  <option>New Travel Enquiry</option>
                  <option>Holiday Package Promotion</option>
                  <option>Lead Qualification</option>
                  <option>Follow-up Calling</option>
                  <option>Booking Confirmation</option>
                  <option>Customer Feedback</option>
                </select>
              </label>
              <label style={{ fontSize: 12, fontWeight: 600 }}>
                Target Segment
                <select
                  value={editSegment}
                  disabled={editCampaign.status === 'running'}
                  onChange={(e) => setEditSegment(e.target.value)}
                  style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1' }}
                >
                  <option value="all_leads">All Eligible Leads</option>
                  <option value="new_leads">New Leads</option>
                  <option value="interested_leads">Interested Leads</option>
                  <option value="qualified_leads">Qualified Leads</option>
                  <option value="follow_up_due">Follow-up Due</option>
                </select>
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <label style={{ fontSize: 12, fontWeight: 600 }}>
                  Max Retries
                  <input
                    type="number"
                    min={0}
                    max={5}
                    disabled={editCampaign.status === 'running'}
                    value={editMaxRetries}
                    onChange={(e) => setEditMaxRetries(Number(e.target.value))}
                    style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                  />
                </label>
                <label style={{ fontSize: 12, fontWeight: 600 }}>
                  Retry Delay (min)
                  <input
                    type="number"
                    min={5}
                    max={1440}
                    disabled={editCampaign.status === 'running'}
                    value={editRetryDelay}
                    onChange={(e) => setEditRetryDelay(Number(e.target.value))}
                    style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                  />
                </label>
              </div>
              <label style={{ fontSize: 12, fontWeight: 600 }}>
                Schedule Date &amp; Time
                <input
                  type="datetime-local"
                  disabled={editCampaign.status === 'running'}
                  value={editScheduleAt}
                  onChange={(e) => setEditScheduleAt(e.target.value)}
                  style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                />
              </label>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
                <button type="button" disabled={editSaving} onClick={() => setEditCampaign(null)} style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff', cursor: 'pointer' }}>
                  Cancel
                </button>
                <button type="submit" disabled={editSaving} style={{ padding: '8px 16px', borderRadius: 8, border: 'none', background: '#2563eb', color: '#fff', fontWeight: 600, cursor: 'pointer' }}>
                  {editSaving ? 'Saving...' : 'Save Campaign'}
                </button>
              </div>
            </form>
          </div>,
          document.body,
        )}
    </div>
  );
};
