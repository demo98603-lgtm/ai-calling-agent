import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Send, ExternalLink, X } from 'lucide-react';
import { crmApi } from '../../services/api';
import { PageHeader } from '../../components/PageHeader';
import { useToast } from '../../hooks/useToast';
import { useWhatsAppAccount } from '../../contexts/WhatsAppAccountContext';
import './CrmShared.css';

interface QuotationFormState {
  contactId: string;
  packageId: string;
  customerName: string;
  contactNumber: string;
  destination: string;
  packageName: string;
  travelDate: string;
  travellers: number | string;
  rooms: number | string;
  packagePrice: number | string;
  discount: number | string;
  taxes: number | string;
  validUntil: string;
  termsAndConditions: string;
}

export function CrmQuotations() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const { selectedSessionId, activeSession } = useWhatsAppAccount();
  const [statusFilter, setStatusFilter] = useState('all');
  const [showModal, setShowModal] = useState(false);
  const [form, setForm] = useState<QuotationFormState>({
    contactId: '',
    packageId: '',
    customerName: '',
    contactNumber: '',
    destination: '',
    packageName: '',
    travelDate: '',
    travellers: 2,
    rooms: 1,
    packagePrice: 0,
    discount: 0,
    taxes: 0,
    validUntil: '',
    termsAndConditions: '50% advance required for booking confirmation.',
  });

  const { data, isLoading } = useQuery({
    queryKey: ['crm-quotations', statusFilter, selectedSessionId],
    queryFn: () =>
      crmApi.listQuotations({
        status: statusFilter,
        sessionId: selectedSessionId !== 'all' ? selectedSessionId : undefined,
      }),
  });

  const { data: contactsData } = useQuery({
    queryKey: ['crm-contacts-select'],
    queryFn: () => crmApi.listContacts({ take: 200 }),
  });

  const { data: packagesData } = useQuery({
    queryKey: ['crm-packages-select'],
    queryFn: () => crmApi.listPackages({ activeOnly: true, take: 200 }),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      crmApi.createQuotation({
        ...form,
        travellers: Number(form.travellers),
        rooms: Number(form.rooms),
        packagePrice: Number(form.packagePrice),
        discount: Number(form.discount || 0),
        taxes: Number(form.taxes || 0),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['crm-quotations'] });
      setShowModal(false);
      toast.success('Quotation created');
    },
    onError: (e: Error) => toast.error(e.message || 'Failed to create quotation'),
  });

  const sendMutation = useMutation({
    mutationFn: (id: string) => crmApi.sendQuotation(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['crm-quotations'] });
      queryClient.invalidateQueries({ queryKey: ['crm-contacts'] });
      toast.success('Quotation sent on WhatsApp & CRM status updated to Quote Sent!');
    },
    onError: (e: Error) => toast.error(e.message || 'Failed to send quotation on WhatsApp'),
  });

  const quotes = data?.items || [];
  const contacts = contactsData?.items || [];
  const packages = packagesData?.items || [];

  return (
    <div className="crm-page">
      <PageHeader
        title="Quotations"
        subtitle={`Number: ${activeSession ? activeSession.pushName || activeSession.name : 'All Numbers'} · Generate travel quotations & send via WhatsApp`}
        actions={
          <button className="btn btn-primary" onClick={() => setShowModal(true)}>
            <Plus size={15} /> Create Quotation
          </button>
        }
      />

      <div className="crm-topbar-controls">
        <div className="crm-switcher-group">
          {['all', 'draft', 'sent', 'viewed', 'accepted', 'rejected', 'expired'].map(st => (
            <button
              key={st}
              className={`crm-tab-btn ${statusFilter === st ? 'active' : ''}`}
              onClick={() => setStatusFilter(st)}
            >
              {st.toUpperCase()}
            </button>
          ))}
        </div>
      </div>

      <div className="crm-card">
        <div className="crm-table-wrap">
          <table className="crm-table">
            <thead>
              <tr>
                <th>Quotation #</th>
                <th>Customer</th>
                <th>Package & Destination</th>
                <th>Travellers</th>
                <th>Total Amount</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {isLoading ? (
                <tr>
                  <td colSpan={7} className="text-center text-muted">
                    Loading quotations...
                  </td>
                </tr>
              ) : quotes.length === 0 ? (
                <tr>
                  <td colSpan={7} className="text-center text-muted">
                    No quotations yet.
                  </td>
                </tr>
              ) : (
                quotes.map(q => (
                  <tr key={q.id}>
                    <td>
                      <code>{q.quotationNumber}</code>
                    </td>
                    <td>
                      <strong>{q.customerName}</strong>
                      <div className="text-muted" style={{ fontSize: '0.75rem' }}>
                        +{q.contactNumber}
                      </div>
                    </td>
                    <td>
                      {q.packageName} ({q.destination})
                    </td>
                    <td>
                      {q.travellers} pax / {q.rooms} rooms
                    </td>
                    <td>
                      <strong>
                        {q.currency} {q.totalAmount.toLocaleString()}
                      </strong>
                      {q.baseCurrency && q.baseTotalAmount != null && q.currency !== q.baseCurrency && (
                        <div className="text-muted" style={{ fontSize: '0.72rem' }}>
                          Base: {q.baseCurrency} {Number(q.baseTotalAmount).toLocaleString()}
                        </div>
                      )}
                    </td>
                    <td>
                      <span className={`crm-badge ${q.status === 'sent' ? 'blue' : q.status === 'accepted' ? 'green' : 'amber'}`}>
                        {q.status}
                      </span>
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: '0.4rem' }}>
                        <a
                          className="btn btn-secondary btn-sm"
                          href={`/api/crm/quotations/${q.id}/preview`}
                          target="_blank"
                          rel="noreferrer"
                          title="Preview / Print PDF"
                        >
                          <ExternalLink size={14} /> Preview
                        </a>
                        <button
                          className="btn btn-primary btn-sm"
                          onClick={() => sendMutation.mutate(q.id)}
                          disabled={sendMutation.isPending}
                        >
                          <Send size={14} /> Send WhatsApp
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

      {showModal && (
        <div className="crm-modal-backdrop" onClick={() => setShowModal(false)}>
          <div className="crm-modal" onClick={e => e.stopPropagation()}>
            <div className="crm-card-header">
              <h3 className="crm-card-title">New Travel Quotation</h3>
              <button className="btn-icon" onClick={() => setShowModal(false)}>
                <X size={18} />
              </button>
            </div>
            <div className="crm-form-grid">
              <div>
                <label className="form-label">Select Customer *</label>
                <select
                  className="form-control"
                  value={form.contactId}
                  onChange={e => {
                    const c = contacts.find(x => x.id === e.target.value);
                    setForm({
                      ...form,
                      contactId: e.target.value,
                      customerName: c?.name || '',
                      contactNumber: c?.whatsappNumber || '',
                      destination: c?.destination || form.destination,
                      travelDate: c?.travelStartDate || form.travelDate,
                      travellers: (c?.adults || 2) + (c?.children || 0),
                    });
                  }}
                >
                  <option value="">-- Choose Contact --</option>
                  {contacts.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.name} (+{c.whatsappNumber})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="form-label">Select Package</label>
                <select
                  className="form-control"
                  value={form.packageId}
                  onChange={e => {
                    const p = packages.find(x => x.id === e.target.value);
                    setForm({
                      ...form,
                      packageId: e.target.value,
                      packageName: p?.name || '',
                      destination: p?.destination || form.destination,
                      packagePrice: p?.pricePerPerson || 0,
                    });
                  }}
                >
                  <option value="">-- Custom / Choose Package --</option>
                  {packages.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.currency} {p.pricePerPerson})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="form-label">Package Name *</label>
                <input
                  className="form-control"
                  value={form.packageName}
                  onChange={e => setForm({ ...form, packageName: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Destination *</label>
                <input
                  className="form-control"
                  value={form.destination}
                  onChange={e => setForm({ ...form, destination: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Price Per Person *</label>
                <input
                  type="number"
                  className="form-control"
                  value={form.packagePrice}
                  onChange={e => setForm({ ...form, packagePrice: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Travellers *</label>
                <input
                  type="number"
                  className="form-control"
                  value={form.travellers}
                  onChange={e => setForm({ ...form, travellers: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Discount</label>
                <input
                  type="number"
                  className="form-control"
                  value={form.discount}
                  onChange={e => setForm({ ...form, discount: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Taxes</label>
                <input
                  type="number"
                  className="form-control"
                  value={form.taxes}
                  onChange={e => setForm({ ...form, taxes: e.target.value })}
                />
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
              <button className="btn btn-secondary" onClick={() => setShowModal(false)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={() => createMutation.mutate()} disabled={createMutation.isPending}>
                Create Quotation
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
