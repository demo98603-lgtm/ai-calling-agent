import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Search,
  Plus,
  Download,
  Columns,
  Table as TableIcon,
  MessageSquare,
  Calendar,
  Edit,
  X,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { crmApi, type CrmContact, type LeadStatus } from '../../services/api';
import { PageHeader } from '../../components/PageHeader';
import { useToast } from '../../hooks/useToast';
import { useWhatsAppAccount } from '../../contexts/WhatsAppAccountContext';
import { useProfilePictures } from '../../hooks/useProfilePictures';
import { CrmAvatar } from '../../components/CrmAvatar';
import './CrmShared.css';

const STATUS_TABS: Array<{ key: string; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'new', label: 'New' },
  { key: 'qualified', label: 'Qualified' },
  { key: 'engaged', label: 'Engaged' },
  { key: 'hot', label: 'Hot' },
  { key: 'quote_sent', label: 'Quote Sent' },
  { key: 'call_scheduled', label: 'Call Scheduled' },
  { key: 'booked', label: 'Booked' },
  { key: 'past_customer', label: 'PastCustomer' },
  { key: 'cold', label: 'Cold' },
  { key: 'lost', label: 'Lost' },
];

const UPDATE_CONTACT_ALLOWED_KEYS = [
  'name',
  'whatsappNumber',
  'email',
  'destination',
  'travelStartDate',
  'returnDate',
  'adults',
  'children',
  'childrenAges',
  'rooms',
  'budget',
  'currency',
  'country',
  'phoneCountryCode',
  'preferredCurrency',
  'currencyConfirmedByCustomer',
  'tripDuration',
  'hotelPreference',
  'transportPreference',
  'specialRequirements',
  'leadStatus',
  'source',
  'campaign',
  'assignedAgentId',
  'nextFollowUpAt',
  'internalNotes',
  'aiEnabled',
  'optOut',
] as const;

function pickWhitelistedContactPayload(input: Partial<CrmContact>, isUpdate: boolean): Partial<CrmContact> {
  const out: Record<string, unknown> = {};
  for (const key of UPDATE_CONTACT_ALLOWED_KEYS) {
    if (!isUpdate && key === 'optOut') continue;
    const val = (input as Record<string, unknown>)[key];
    if (val !== undefined) {
      out[key] = key === 'nextFollowUpAt' && val === '' ? undefined : val;
    }
  }
  return out as Partial<CrmContact>;
}

export function CrmContacts() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const { selectedSessionId, activeSession } = useWhatsAppAccount();

  const [statusTab, setStatusTab] = useState('all');
  const [viewMode, setViewMode] = useState<'table' | 'kanban'>('table');
  const [search, setSearch] = useState('');
  const [destFilter, setDestFilter] = useState('');
  const [agentFilter, setAgentFilter] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editing, setEditing] = useState<CrmContact | null>(null);
  const [form, setForm] = useState<Partial<CrmContact>>({
    name: '',
    whatsappNumber: '',
    destination: '',
    travelStartDate: '',
    adults: 2,
    children: 0,
    budget: 50000,
    leadStatus: 'new',
  });

  const { data, isLoading } = useQuery({
    queryKey: ['crm-contacts', statusTab, search, destFilter, agentFilter, selectedSessionId],
    queryFn: () =>
      crmApi.listContacts({
        leadStatus: statusTab,
        search: search || undefined,
        destination: destFilter || undefined,
        assignedAgentId: agentFilter || undefined,
        sessionId: selectedSessionId !== 'all' ? selectedSessionId : undefined,
        take: 100,
      }),
  });

  const { data: team = [] } = useQuery({
    queryKey: ['crm-team'],
    queryFn: () => crmApi.listTeam(),
  });

  const saveMutation = useMutation({
    mutationFn: () =>
      editing
        ? crmApi.updateContact(editing.id, pickWhitelistedContactPayload(form, true))
        : crmApi.createContact(pickWhitelistedContactPayload(form, false)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['crm-contacts'] });
      setShowCreateModal(false);
      setEditing(null);
      toast.success(editing ? 'Contact updated' : 'Contact created');
    },
    onError: (e: any) => toast.error(e.message || 'Save failed'),
  });

  const statusChangeMutation = useMutation({
    mutationFn: ({ id, leadStatus }: { id: string; leadStatus: LeadStatus }) =>
      crmApi.updateContact(id, { leadStatus }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['crm-contacts'] });
      toast.success('Lead status updated');
    },
  });

  const contacts = data?.items || [];
  const counts = data?.counts || {};
  const picSessionId =
    (selectedSessionId !== 'all' ? selectedSessionId : undefined) ||
    activeSession?.id ||
    contacts.find(c => c.sessionId)?.sessionId ||
    undefined;
  const contactJidForPic = (c: CrmContact) =>
    c.chatId || (c.whatsappNumber ? `${c.whatsappNumber.replace(/[^\d]/g, '')}@s.whatsapp.net` : '');
  const contactPicIds = contacts.map(contactJidForPic).filter(Boolean);
  const { data: profilePics = {} } = useProfilePictures(picSessionId, contactPicIds);

  return (
    <div className="crm-page">
      <PageHeader
        title="Contacts & Lead Pipeline"
        subtitle="Manage travel inquiries across all 9 pipeline stages with Table & Kanban views"
        actions={
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <a className="btn btn-secondary" href="/api/crm/contacts/export/csv" target="_blank" rel="noreferrer">
              <Download size={15} /> Export CSV
            </a>
            <button
              className="btn btn-primary"
              onClick={() => {
                setEditing(null);
                setForm({ name: '', whatsappNumber: '', destination: '', adults: 2, leadStatus: 'new' });
                setShowCreateModal(true);
              }}
            >
              <Plus size={15} /> Add Contact
            </button>
          </div>
        }
      />

      {/* 9 Clickable Status Tabs */}
      <div className="crm-topbar-controls">
        <div className="crm-switcher-group">
          {STATUS_TABS.map(tab => (
            <button
              key={tab.key}
              className={`crm-tab-btn ${statusTab === tab.key ? 'active' : ''}`}
              onClick={() => setStatusTab(tab.key)}
            >
              {tab.label}
              <span className="crm-tab-count">{counts[tab.key] ?? 0}</span>
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: '0.35rem' }}>
          <button
            className={`crm-tab-btn ${viewMode === 'table' ? 'active' : ''}`}
            onClick={() => setViewMode('table')}
          >
            <TableIcon size={14} /> Table
          </button>
          <button
            className={`crm-tab-btn ${viewMode === 'kanban' ? 'active' : ''}`}
            onClick={() => setViewMode('kanban')}
          >
            <Columns size={14} /> Kanban
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="crm-topbar-controls">
        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', flex: 1, alignItems: 'center' }}>
          <div style={{ position: 'relative', flex: '1 1 260px', maxWidth: 340 }}>
            <Search size={15} style={{ position: 'absolute', left: 12, top: 13, color: '#667085', pointerEvents: 'none' }} />
            <input
              className="form-control"
              style={{ paddingLeft: 36 }}
              placeholder="Search name or WhatsApp..."
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>
          <input
            className="form-control"
            style={{ width: 200, flex: '0 1 200px' }}
            placeholder="Filter destination..."
            value={destFilter}
            onChange={e => setDestFilter(e.target.value)}
          />
          <select
            className="form-control"
            style={{ width: 200, flex: '0 1 200px' }}
            value={agentFilter}
            onChange={e => setAgentFilter(e.target.value)}
          >
            <option value="">All Agents</option>
            {team.map(m => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {viewMode === 'table' ? (
        <div className="crm-card">
          <div className="crm-table-wrap">
            <table className="crm-table">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>WhatsApp</th>
                  <th>Destination</th>
                  <th>Travel Date</th>
                  <th>Travellers</th>
                  <th>Budget</th>
                  <th>Source</th>
                  <th>Lead Status</th>
                  <th>Last Contact</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {isLoading ? (
                  <tr>
                    <td colSpan={10} className="text-center text-muted">
                      Loading contacts...
                    </td>
                  </tr>
                ) : contacts.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="text-center text-muted">
                      No contacts found in this stage.
                    </td>
                  </tr>
                ) : (
                  contacts.map(c => (
                    <tr key={c.id}>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                          <CrmAvatar name={c.name} pictureUrl={profilePics[contactJidForPic(c)]} />
                          <strong>{c.name}</strong>
                          {c.optOut && (
                            <span className="crm-badge red" style={{ fontSize: '0.68rem' }}>
                              DND
                            </span>
                          )}
                        </div>
                      </td>
                      <td>
                        <code>{c.phoneE164 || `+${c.whatsappNumber}`}</code>
                        <div style={{ display: 'flex', gap: '0.3rem', marginTop: '0.2rem', flexWrap: 'wrap' }}>
                          {c.country && <span className="crm-badge gray" style={{ fontSize: '0.68rem' }}>{c.country}</span>}
                          {c.preferredCurrency && (
                            <span className="crm-badge blue" style={{ fontSize: '0.68rem' }}>
                              {c.preferredCurrency}
                            </span>
                          )}
                        </div>
                      </td>
                      <td>{c.destination || '—'}</td>
                      <td>{c.travelStartDate || '—'}</td>
                      <td>{c.adults ? `${c.adults}A${c.children ? ` + ${c.children}C` : ''}` : '—'}</td>
                      <td>{c.budget ? `${c.preferredCurrency || c.currency} ${c.budget.toLocaleString()}` : '—'}</td>
                      <td>
                        <span className={`crm-badge ${c.source?.includes('ad') ? 'purple' : c.source?.includes('form') ? 'blue' : 'gray'}`} style={{ fontSize: '0.72rem' }}>
                          {c.source || 'whatsapp'}
                        </span>
                        {c.campaign && <div style={{ fontSize: '0.68rem', color: '#666', marginTop: 2 }}>{c.campaign}</div>}
                      </td>
                      <td>
                        <select
                          className="form-control"
                          style={{ padding: '0.25rem 0.4rem', fontSize: '0.78rem', width: 'auto' }}
                          value={c.leadStatus}
                          onChange={e =>
                            statusChangeMutation.mutate({ id: c.id, leadStatus: e.target.value as LeadStatus })
                          }
                        >
                          {STATUS_TABS.filter(t => t.key !== 'all').map(t => (
                            <option key={t.key} value={t.key}>
                              {t.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>{c.lastContactAt ? new Date(c.lastContactAt).toLocaleDateString() : '—'}</td>
                      <td>
                        <div style={{ display: 'flex', gap: '0.35rem' }}>
                          <button
                            className="btn btn-secondary btn-sm"
                            title="Open WhatsApp Chat"
                            onClick={() => {
                              const targetChatId = c.chatId || `${c.whatsappNumber}@s.whatsapp.net`;
                              const params = new URLSearchParams({ chatId: targetChatId });
                              if (c.sessionId) params.set('sessionId', c.sessionId);
                              navigate(`/crm/inbox?${params.toString()}`);
                            }}
                          >
                            <MessageSquare size={14} />
                          </button>
                          <button
                            className="btn btn-secondary btn-sm"
                            title="Schedule Follow-up"
                            onClick={() => navigate('/crm/follow-ups')}
                          >
                            <Calendar size={14} />
                          </button>
                          <button
                            className="btn btn-secondary btn-sm"
                            title="Edit Contact"
                            onClick={() => {
                              setEditing(c);
                              setForm(c);
                              setShowCreateModal(true);
                            }}
                          >
                            <Edit size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="crm-kanban-board">
          {STATUS_TABS.filter(t => t.key !== 'all').map(col => {
            const colItems = contacts.filter(c => c.leadStatus === col.key);
            return (
              <div key={col.key} className="crm-kanban-col">
                <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600, fontSize: '0.88rem' }}>
                  <span>{col.label}</span>
                  <span className="crm-badge blue">{colItems.length}</span>
                </div>
                {colItems.map(c => (
                  <div key={c.id} className="crm-kanban-card">
                    <strong>{c.name}</strong>
                    <span className="text-muted">+{c.whatsappNumber}</span>
                    {c.destination && <span>📍 {c.destination}</span>}
                    {c.budget && (
                      <span>
                        💰 {c.currency} {c.budget.toLocaleString()}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}

      {showCreateModal && (
        <div className="crm-modal-backdrop" onClick={() => setShowCreateModal(false)}>
          <div className="crm-modal" onClick={e => e.stopPropagation()}>
            <div className="crm-card-header">
              <h3 className="crm-card-title">{editing ? 'Edit Contact' : 'Add New Contact'}</h3>
              <button className="btn-icon" onClick={() => setShowCreateModal(false)}>
                <X size={18} />
              </button>
            </div>
            <div className="crm-form-grid">
              <div>
                <label className="form-label">Customer Name *</label>
                <input
                  className="form-control"
                  value={form.name || ''}
                  onChange={e => setForm({ ...form, name: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">WhatsApp Number *</label>
                <input
                  className="form-control"
                  value={form.whatsappNumber || ''}
                  onChange={e => setForm({ ...form, whatsappNumber: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Email</label>
                <input
                  className="form-control"
                  value={form.email || ''}
                  onChange={e => setForm({ ...form, email: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Destination</label>
                <input
                  className="form-control"
                  value={form.destination || ''}
                  onChange={e => setForm({ ...form, destination: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Travel Date</label>
                <input
                  className="form-control"
                  value={form.travelStartDate || ''}
                  onChange={e => setForm({ ...form, travelStartDate: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Budget</label>
                <input
                  type="number"
                  className="form-control"
                  value={form.budget ?? ''}
                  onChange={e => setForm({ ...form, budget: Number(e.target.value) })}
                />
              </div>
              <div>
                <label className="form-label">Preferred Currency</label>
                <select
                  className="form-control"
                  value={form.preferredCurrency || form.currency || 'INR'}
                  onChange={e =>
                    setForm({
                      ...form,
                      preferredCurrency: e.target.value,
                      currency: e.target.value,
                      currencyConfirmedByCustomer: true,
                    })
                  }
                >
                  {['INR', 'USD', 'AED', 'GBP', 'EUR', 'SGD', 'CAD', 'AUD', 'THB'].map(cur => (
                    <option key={cur} value={cur}>
                      {cur}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="form-label">Customer Country</label>
                <input
                  className="form-control"
                  placeholder="e.g. India, UAE, USA"
                  value={form.country || ''}
                  onChange={e => setForm({ ...form, country: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Return Date</label>
                <input
                  className="form-control"
                  value={form.returnDate || ''}
                  onChange={e => setForm({ ...form, returnDate: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Trip Duration</label>
                <input
                  className="form-control"
                  value={form.tripDuration || ''}
                  onChange={e => setForm({ ...form, tripDuration: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Adults</label>
                <input
                  type="number"
                  className="form-control"
                  value={form.adults ?? 2}
                  onChange={e => setForm({ ...form, adults: Number(e.target.value) })}
                />
              </div>
              <div>
                <label className="form-label">Children</label>
                <input
                  type="number"
                  className="form-control"
                  value={form.children ?? 0}
                  onChange={e => setForm({ ...form, children: Number(e.target.value) })}
                />
              </div>
              <div>
                <label className="form-label">Rooms</label>
                <input
                  type="number"
                  className="form-control"
                  value={form.rooms ?? ''}
                  onChange={e => setForm({ ...form, rooms: e.target.value ? Number(e.target.value) : null })}
                />
              </div>
              <div>
                <label className="form-label">Hotel Preference</label>
                <input
                  className="form-control"
                  value={form.hotelPreference || ''}
                  onChange={e => setForm({ ...form, hotelPreference: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Transport Preference</label>
                <input
                  className="form-control"
                  value={form.transportPreference || ''}
                  onChange={e => setForm({ ...form, transportPreference: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Lead Status</label>
                <select
                  className="form-control"
                  value={form.leadStatus || 'new'}
                  onChange={e => setForm({ ...form, leadStatus: e.target.value as LeadStatus })}
                >
                  {STATUS_TABS.filter(t => t.key !== 'all').map(t => (
                    <option key={t.key} value={t.key}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <label className="form-label">Special Requirements</label>
                <input
                  className="form-control"
                  value={form.specialRequirements || ''}
                  onChange={e => setForm({ ...form, specialRequirements: e.target.value })}
                />
              </div>
              <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  id="crm-contact-optout"
                  type="checkbox"
                  checked={Boolean(form.optOut)}
                  onChange={e => setForm({ ...form, optOut: e.target.checked })}
                />
                <label htmlFor="crm-contact-optout" className="form-label" style={{ marginBottom: 0 }}>
                  Do Not Disturb (DND / Opt-out from automated voice calls)
                </label>
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
              <button className="btn btn-secondary" onClick={() => setShowCreateModal(false)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
                Save Contact
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
