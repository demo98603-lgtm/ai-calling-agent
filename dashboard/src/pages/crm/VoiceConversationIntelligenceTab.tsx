import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Brain,
  CheckCircle2,
  RefreshCw,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  User,
} from 'lucide-react';
import { TagBadgeList, TagFilterBar, type VoiceTagItem } from './VoiceTagManager';

interface CallSummaryItem {
  id: string;
  customerName?: string | null;
  phoneNumber: string;
  status: string;
  language: string;
  durationSeconds: number;
  summary?: string | null;
  intelligenceData?: Record<string, any> | null;
  tags?: VoiceTagItem[];
  contactTags?: VoiceTagItem[];
  createdAt: string;
}

interface TranscriptRow {
  id: string;
  speaker: string;
  text: string;
  language: string;
  createdAt: string;
}

export const VoiceConversationIntelligenceTab: React.FC<{ availableTags?: VoiceTagItem[] }> = ({
  availableTags = [],
}) => {
  const [calls, setCalls] = useState<CallSummaryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const pageSize = 25;
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [tagMatchMode, setTagMatchMode] = useState<'any' | 'all'>('any');
  const [selectedId, setSelectedId] = useState<string>('');
  const [transcripts, setTranscripts] = useState<TranscriptRow[]>([]);
  const [selectedCall, setSelectedCall] = useState<CallSummaryItem | null>(null);
  const [selectedCallTags, setSelectedCallTags] = useState<VoiceTagItem[]>([]);
  const [selectedContactTags, setSelectedContactTags] = useState<VoiceTagItem[]>([]);
  const [analyzing, setAnalyzing] = useState(false);
  const [msg, setMsg] = useState('');

  const loadCalls = async () => {
    const qs = new URLSearchParams({
      sortBy: 'createdAt',
      sortOrder: 'DESC',
      take: String(pageSize),
      skip: String(page * pageSize),
    });
    if (selectedTagIds.length > 0) {
      qs.set('tagIds', selectedTagIds.join(','));
      qs.set('tagMatch', tagMatchMode);
    }
    const res = await fetch(`/api/voice/calls?${qs.toString()}`, { credentials: 'include' });
    if (res.ok) {
      const data = await res.json();
      const items: CallSummaryItem[] = Array.isArray(data.items) ? data.items : [];
      setCalls(items);
      setTotal(typeof data.total === 'number' ? data.total : items.length);
      if ((!selectedId || !items.some((i) => i.id === selectedId)) && items.length > 0) {
        setSelectedId(items[0].id);
      }
    }
  };

  const loadCallDetail = async (id: string) => {
    if (!id) return;
    const res = await fetch(`/api/voice/calls/${id}`, { credentials: 'include' });
    if (res.ok) {
      const data = await res.json();
      setSelectedCall(data.call);
      setSelectedCallTags(Array.isArray(data.tags) ? data.tags : []);
      setSelectedContactTags(Array.isArray(data.contactTags) ? data.contactTags : []);
      setTranscripts(Array.isArray(data.transcripts) ? data.transcripts : []);
    }
  };

  useEffect(() => {
    void loadCalls();
  }, [page, selectedTagIds, tagMatchMode]);

  useEffect(() => {
    if (selectedId) void loadCallDetail(selectedId);
  }, [selectedId]);

  const handleAnalyze = async () => {
    if (!selectedId) return;
    setAnalyzing(true);
    setMsg('');
    try {
      const res = await fetch(`/api/voice/calls/${selectedId}/analyze`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-Requested-With': 'OpenWA-Dashboard' },
      });
      const data = await res.json();
      if (data.status === 'completed') {
        setMsg('Conversation intelligence analysis completed.');
      } else {
        setMsg(data.reason || `Analysis status: ${data.status}`);
      }
      await loadCallDetail(selectedId);
      await loadCalls();
    } finally {
      setAnalyzing(false);
    }
  };

  const handleActionDecision = async (actionId: string, decision: 'approved' | 'rejected') => {
    if (!selectedId) return;
    const res = await fetch(`/api/voice/calls/${selectedId}/actions/${actionId}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenWA-Dashboard' },
      body: JSON.stringify({ decision }),
    });
    if (res.ok) {
      setMsg(`Action ${decision}.`);
      await loadCallDetail(selectedId);
    }
  };

  const intel = (selectedCall?.intelligenceData || {}) as Record<string, any>;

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
            <Brain size={20} color="#2563eb" />
            Conversation Intelligence &amp; Call Quality
          </h2>
          <div style={{ fontSize: 13, color: '#64748b', marginTop: 2 }}>
            Evidence-based AI call summaries, intent, objections, quality scoring, and CRM follow-up approvals.
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            onClick={() => void loadCalls()}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
          >
            <RefreshCw size={14} /> Refresh
          </button>
          <button
            onClick={() => void handleAnalyze()}
            disabled={!selectedId || analyzing}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 16px', borderRadius: 8, border: 'none', background: '#2563eb', color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
          >
            <Sparkles size={14} />
            {analyzing ? 'Analyzing...' : intel.status === 'completed' ? 'Re-analyze Call' : 'Analyze Call'}
          </button>
        </div>
      </div>

      {msg && (
        <div style={{ padding: '10px 14px', borderRadius: 8, background: '#eff6ff', color: '#1e40af', fontSize: 13 }}>
          {msg}
        </div>
      )}

      {availableTags.length > 0 && (
        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: '10px 14px' }}>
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
      )}

      {/* Main Grid */}
      <div style={{ display: 'grid', gridTemplateColumns: '280px 1fr', gap: 16, alignItems: 'start' }}>
        {/* Call List */}
        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 10, maxHeight: 620, overflowY: 'auto', display: 'grid', gap: 6 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#475569', padding: '4px 6px' }}>
            Select Call ({calls.length} / {total})
          </div>
          {calls.map((c) => {
            const st = c.intelligenceData?.status || 'not_analyzed';
            return (
              <button
                key={c.id}
                onClick={() => setSelectedId(c.id)}
                style={{
                  textAlign: 'left',
                  padding: 10,
                  borderRadius: 8,
                  border: selectedId === c.id ? '1px solid #2563eb' : '1px solid #e2e8f0',
                  background: selectedId === c.id ? '#eff6ff' : '#fff',
                  cursor: 'pointer',
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 600, color: '#0f172a' }}>{c.customerName || 'Unknown Caller'}</div>
                <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>{c.phoneNumber} • {c.status}</div>
                {((c.tags && c.tags.length > 0) || (c.contactTags && c.contactTags.length > 0)) && (
                  <div style={{ marginTop: 4 }}>
                    <TagBadgeList tags={c.tags} contactTags={c.contactTags} maxVisible={2} />
                  </div>
                )}
                <div style={{ fontSize: 11, marginTop: 4, color: st === 'completed' ? '#047857' : '#64748b' }}>
                  Analysis: {st.replace(/_/g, ' ')}
                </div>
              </button>
            );
          })}
          {total > pageSize && (
            <div style={{ display: 'flex', justifyContent: 'space-between', paddingTop: 6, fontSize: 12 }}>
              <button
                type="button"
                disabled={page === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', cursor: page === 0 ? 'not-allowed' : 'pointer' }}
              >
                Prev
              </button>
              <span style={{ color: '#64748b', alignSelf: 'center' }}>
                {page + 1} / {Math.max(1, Math.ceil(total / pageSize))}
              </span>
              <button
                type="button"
                disabled={(page + 1) * pageSize >= total}
                onClick={() => setPage((p) => p + 1)}
                style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', cursor: (page + 1) * pageSize >= total ? 'not-allowed' : 'pointer' }}
              >
                Next
              </button>
            </div>
          )}
        </div>

        {/* Intelligence Detail */}
        <div style={{ display: 'grid', gap: 16 }}>
          {/* Summary & Intent */}
          <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 16, display: 'grid', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: 16, color: '#0f172a' }}>AI Summary &amp; Intent</h3>
              <span style={{ fontSize: 12, color: '#64748b' }}>
                Status: <strong>{intel.status || 'Not Analyzed'}</strong>
              </span>
            </div>
            <div style={{ fontSize: 13, color: '#334155', lineHeight: 1.5 }}>
              {intel.summary || selectedCall?.summary || 'No AI summary generated yet. Click "Analyze Call" to run Gemini analysis.'}
            </div>
            {(selectedCallTags.length > 0 || selectedContactTags.length > 0) && (
              <div style={{ padding: 8, borderRadius: 8, background: '#f8fafc', border: '1px solid #e2e8f0', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>CRM Tags (Separate from AI Labels):</span>
                <TagBadgeList tags={selectedCallTags} contactTags={selectedContactTags} maxVisible={10} />
              </div>
            )}
            {intel.intent && (
              <div style={{ padding: 10, borderRadius: 8, background: '#f8fafc', border: '1px solid #e2e8f0', fontSize: 13 }}>
                <strong>Customer Intent:</strong> {intel.intent.category} — <span style={{ color: '#475569' }}>{intel.intent.evidence}</span>
              </div>
            )}
          </div>

          {/* Quality Dimensions */}
          {Array.isArray(intel.qualityDimensions) && intel.qualityDimensions.length > 0 && (
            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 16 }}>
              <h3 style={{ margin: '0 0 10px', fontSize: 15, color: '#0f172a' }}>Call Quality Analysis</h3>
              <div style={{ display: 'grid', gap: 8 }}>
                {intel.qualityDimensions.map((q: any, i: number) => (
                  <div key={i} style={{ padding: 10, borderRadius: 8, background: '#f8fafc', border: '1px solid #e2e8f0', fontSize: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, color: '#0f172a' }}>
                      <span>{q.name}</span>
                      <span>{q.score}/10</span>
                    </div>
                    <div style={{ color: '#475569', marginTop: 4 }}>{q.explanation}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Objections */}
          {Array.isArray(intel.objections) && intel.objections.length > 0 && (
            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 16 }}>
              <h3 style={{ margin: '0 0 10px', fontSize: 15, color: '#0f172a', display: 'flex', alignItems: 'center', gap: 6 }}>
                <AlertTriangle size={15} color="#b45309" /> Customer Objections
              </h3>
              <div style={{ display: 'grid', gap: 8 }}>
                {intel.objections.map((o: any, i: number) => (
                  <div key={i} style={{ padding: 10, borderRadius: 8, background: '#fffbeb', border: '1px solid #fde68a', fontSize: 12 }}>
                    <div><strong>{o.category}:</strong> &ldquo;{o.excerpt}&rdquo;</div>
                    <div style={{ color: '#475569', marginTop: 4 }}><strong>Suggested Response:</strong> {o.suggestedResponse}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Suggested CRM Actions */}
          {Array.isArray(intel.suggestedActions) && intel.suggestedActions.length > 0 && (
            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 16 }}>
              <h3 style={{ margin: '0 0 10px', fontSize: 15, color: '#0f172a' }}>Suggested CRM Actions</h3>
              <div style={{ display: 'grid', gap: 8 }}>
                {intel.suggestedActions.map((a: any) => (
                  <div key={a.id} style={{ padding: 10, borderRadius: 8, background: '#f8fafc', border: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, fontSize: 12 }}>
                    <div>
                      <strong>{a.type.replace(/_/g, ' ')}:</strong> {a.reason}
                    </div>
                    {a.status === 'pending' ? (
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button onClick={() => void handleActionDecision(a.id, 'approved')} style={{ padding: '4px 10px', borderRadius: 6, border: 'none', background: '#16a34a', color: '#fff', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <ThumbsUp size={12} /> Approve
                        </button>
                        <button onClick={() => void handleActionDecision(a.id, 'rejected')} style={{ padding: '4px 10px', borderRadius: 6, border: '1px solid #fecaca', background: '#fef2f2', color: '#b91c1c', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <ThumbsDown size={12} /> Reject
                        </button>
                      </div>
                    ) : (
                      <span style={{ fontWeight: 600, color: a.status === 'approved' ? '#047857' : '#b91c1c', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <CheckCircle2 size={13} /> {a.status}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Transcript Viewer */}
          <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 16 }}>
            <h3 style={{ margin: '0 0 10px', fontSize: 15, color: '#0f172a' }}>Call Transcript ({transcripts.length})</h3>
            {transcripts.length === 0 ? (
              <div style={{ fontSize: 13, color: '#64748b' }}>No transcript recorded for this call.</div>
            ) : (
              <div style={{ display: 'grid', gap: 8, maxHeight: 260, overflowY: 'auto' }}>
                {transcripts.map((t) => (
                  <div key={t.id} style={{ padding: 8, borderRadius: 8, background: t.speaker === 'customer' ? '#f8fafc' : '#eff6ff', fontSize: 12 }}>
                    <div style={{ fontWeight: 700, color: '#475569', marginBottom: 2, display: 'flex', alignItems: 'center', gap: 5 }}>
                      {t.speaker === 'customer' ? <User size={12} /> : <Bot size={12} color="#2563eb" />}
                      {t.speaker.toUpperCase()} • {new Date(t.createdAt).toLocaleTimeString()}
                    </div>
                    <div>{t.text}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
