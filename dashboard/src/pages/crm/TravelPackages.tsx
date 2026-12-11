import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Search, Eye, Edit, Power, X, Trash2, ChevronDown, ChevronUp } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { crmApi, type TravelPackage } from '../../services/api';
import { PageHeader } from '../../components/PageHeader';
import { useToast } from '../../hooks/useToast';
import './CrmShared.css';

const CATEGORIES = [
  'all',
  'Domestic Packages',
  'International Packages',
  'Honeymoon Packages',
  'Family Packages',
  'Group Tours',
  'Adventure Packages',
  'Weekend Packages',
  'Custom Packages',
  'Corporate Travel',
];

export function TravelPackages() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();

  const [category, setCategory] = useState('all');
  const [search, setSearch] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editing, setEditing] = useState<TravelPackage | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TravelPackage | null>(null);
  const [modalTab, setModalTab] = useState<'basic' | 'durations' | 'itinerary'>('basic');
  const [expandedDayIdx, setExpandedDayIdx] = useState<number | null>(0);
  const defaultForm = () => ({
    name: '',
    destination: '',
    country: 'India',
    category: 'Domestic Packages',
    duration: '5 Nights / 6 Days',
    days: 6,
    nights: 5,
    startingPrice: 25000,
    pricePerPerson: 25000,
    childPrice: 15000,
    currency: 'INR',
    hotelCategory: '4 Star',
    meals: 'Breakfast & Dinner',
    inclusionsText: 'Hotel stay\nAirport transfers\nSightseeing',
    exclusionsText: 'Airfare\nPersonal expenses',
    description: '',
    featured: false,
    isActive: true,
    durationOptions: [] as Array<{
      label: string;
      days: number;
      nights: number;
      startingPrice: number;
      pricePerPerson?: number;
      summary?: string;
    }>,
    packageHighlights: {
      transferIncluded: true,
      stayIncluded: true,
      mealIncluded: true,
      sightseeingIncluded: true,
      guideIncluded: false,
      gstIncluded: false,
      tcsIncluded: false,
    },
    itinerary: [] as Array<{
      day: number;
      title: string;
      description: string;
      meals?: string;
      transferVehicle?: string;
      transferFrom?: string;
      transferTo?: string;
      transferStops?: string[];
      activities?: string;
      stayAt?: string;
      checkInTime?: string;
      checkOutTime?: string;
      hotelCategory?: string;
      breakfastIncluded?: boolean;
      lunchIncluded?: boolean;
      dinnerIncluded?: boolean;
    }>,
  });
  const [form, setForm] = useState<any>(defaultForm);

  const { data, isLoading } = useQuery({
    queryKey: ['crm-packages', category, search],
    queryFn: () => crmApi.listPackages({ category, search: search || undefined, take: 100 }),
  });

  const saveMutation = useMutation({
    mutationFn: () => {
      const payload = {
        name: form.name,
        destination: form.destination,
        country: form.country,
        category: form.category,
        duration: form.duration,
        days: Number(form.days),
        nights: Number(form.nights),
        startingPrice: Number(form.startingPrice),
        pricePerPerson: Number(form.pricePerPerson),
        childPrice: Number(form.childPrice || 0),
        currency: form.currency || 'INR',
        hotelCategory: form.hotelCategory,
        meals: form.meals,
        description: form.description,
        inclusions: (form.inclusionsText || '')
          .split('\n')
          .map((s: string) => s.trim())
          .filter(Boolean),
        exclusions: (form.exclusionsText || '')
          .split('\n')
          .map((s: string) => s.trim())
          .filter(Boolean),
        durationOptions: (form.durationOptions || []).map((d: any) => ({
          label: String(d.label || `${d.days} days`),
          days: Number(d.days || 1),
          nights: Number(d.nights || 0),
          startingPrice: Number(d.startingPrice || 0),
          pricePerPerson: Number(d.pricePerPerson || d.startingPrice || 0),
          summary: d.summary || undefined,
        })),
        packageHighlights: form.packageHighlights || {},
        itinerary: (form.itinerary || []).map((day: any, idx: number) => ({
          day: Number(day.day || idx + 1),
          title: String(day.title || `Day ${idx + 1}`),
          description: String(day.description || ''),
          meals: day.meals || undefined,
          transferVehicle: day.transferVehicle || undefined,
          transferFrom: day.transferFrom || undefined,
          transferTo: day.transferTo || undefined,
          transferStops: Array.isArray(day.transferStops)
            ? day.transferStops.filter(Boolean)
            : String(day.transferStopsText || '')
                .split(',')
                .map((s: string) => s.trim())
                .filter(Boolean),
          activities: day.activities || undefined,
          stayAt: day.stayAt || undefined,
          checkInTime: day.checkInTime || undefined,
          checkOutTime: day.checkOutTime || undefined,
          hotelCategory: day.hotelCategory || undefined,
          breakfastIncluded: Boolean(day.breakfastIncluded),
          lunchIncluded: Boolean(day.lunchIncluded),
          dinnerIncluded: Boolean(day.dinnerIncluded),
        })),
        featured: Boolean(form.featured),
        isActive: Boolean(form.isActive),
      };
      return editing ? crmApi.updatePackage(editing.id, payload) : crmApi.createPackage(payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['crm-packages'] });
      setShowModal(false);
      setEditing(null);
      toast.success(editing ? 'Package updated' : 'Travel package created');
    },
    onError: (e: any) => toast.error(e.message || 'Failed to save package'),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => crmApi.deletePackage(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['crm-packages'] });
      setDeleteTarget(null);
      toast.success('Package deleted');
    },
    onError: (e: any) => toast.error(e.message || 'Failed to delete package'),
  });

  const toggleActiveMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) => crmApi.updatePackage(id, { isActive }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['crm-packages'] });
      toast.success('Package status updated');
    },
  });

  const packages = data?.items || [];

  return (
    <div className="crm-page">
      <PageHeader
        title="Travel Packages"
        subtitle="Central database of travel packages used dynamically by the Sales Team and Gemini AI"
        actions={
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button
              className="btn btn-secondary"
              onClick={() => {
                const sample = 'packageCode,name,destination,country,category,duration,days,nights,startingPrice,pricePerPerson,hotelCategory,meals,description,inclusions,exclusions,itinerary\nDXB-001,Dubai Splendor 5D/4N,Dubai,UAE,International Packages,4 Nights / 5 Days,5,4,45000,45000,4 Star,Breakfast & Dinner,Burj Khalifa & Desert Safari,Hotel stay|Airport transfers|Sightseeing,Airfare|Personal expenses,Day 1: Arrival & Marina Cruise|Day 2: Dubai City Tour & Burj Khalifa|Day 3: Desert Safari|Day 4: Abu Dhabi Tour|Day 5: Departure';
                const blob = new Blob([sample], { type: 'text/csv' });
                const a = document.createElement('a');
                a.href = URL.createObjectURL(blob);
                a.download = 'jainam-packages-sample.csv';
                a.click();
              }}
            >
              Sample CSV
            </button>
            <label className="btn btn-secondary" style={{ cursor: 'pointer', margin: 0 }}>
              Import CSV
              <input
                type="file"
                accept=".csv,text/csv"
                style={{ display: 'none' }}
                onChange={async e => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const csv = await file.text();
                  const res = await fetch('/api/crm/packages/import-csv', {
                    method: 'POST',
                    credentials: 'include',
                    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenWA-Dashboard' },
                    body: JSON.stringify({ csv }),
                  });
                  if (res.ok) {
                    const data = await res.json();
                    alert(`Imported: ${data.imported}, Skipped: ${data.skipped}`);
                    window.location.reload();
                  } else {
                    const errData = await res.json().catch(() => ({}));
                    alert(`CSV import failed: ${errData.message || res.statusText}`);
                  }
                }}
              />
            </label>
            <button
              className="btn btn-primary"
              onClick={() => {
                setEditing(null);
                setForm(defaultForm());
                setModalTab('basic');
                setShowModal(true);
              }}
            >
              <Plus size={15} /> Create Package
            </button>
          </div>
        }
      />

      <div className="crm-topbar-controls">
        <div className="crm-switcher-group">
          {CATEGORIES.map(c => (
            <button
              key={c}
              className={`crm-tab-btn ${category === c ? 'active' : ''}`}
              onClick={() => setCategory(c)}
            >
              {c === 'all' ? 'All Categories' : c}
            </button>
          ))}
        </div>
        <div style={{ position: 'relative', minWidth: 220 }}>
          <Search size={15} style={{ position: 'absolute', left: 10, top: 11, color: '#64748b' }} />
          <input
            className="form-control"
            style={{ paddingLeft: 32 }}
            placeholder="Search packages..."
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        </div>
      </div>

      {isLoading ? (
        <div className="crm-card text-center text-muted">Loading packages...</div>
      ) : packages.length === 0 ? (
        <div className="crm-card text-center text-muted" style={{ padding: '3rem' }}>
          No travel packages found. Click <strong>Create Package</strong> to add your first package.
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 12, padding: '8px 12px', background: '#f8fafc', borderRadius: 8, border: '1px solid #e2e8f0' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', margin: 0 }}>
              <input
                type="checkbox"
                checked={packages.length > 0 && selectedIds.length === packages.length}
                onChange={e => setSelectedIds(e.target.checked ? packages.map(p => p.id) : [])}
              />
              Select All ({selectedIds.length}/{packages.length})
            </label>
            {selectedIds.length > 0 && (
              <>
                <button
                  className="btn btn-secondary"
                  onClick={async () => {
                    await fetch('/api/crm/packages/bulk-action', {
                      method: 'POST',
                      credentials: 'include',
                      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenWA-Dashboard' },
                      body: JSON.stringify({ ids: selectedIds, action: 'activate' }),
                    });
                    window.location.reload();
                  }}
                >
                  Activate ({selectedIds.length})
                </button>
                <button
                  className="btn btn-secondary"
                  onClick={async () => {
                    await fetch('/api/crm/packages/bulk-action', {
                      method: 'POST',
                      credentials: 'include',
                      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenWA-Dashboard' },
                      body: JSON.stringify({ ids: selectedIds, action: 'deactivate' }),
                    });
                    window.location.reload();
                  }}
                >
                  Deactivate ({selectedIds.length})
                </button>
                <button
                  className="btn btn-secondary"
                  style={{ color: '#dc2626' }}
                  onClick={async () => {
                    if (!confirm(`Delete ${selectedIds.length} selected package(s)?`)) return;
                    await fetch('/api/crm/packages/bulk-action', {
                      method: 'POST',
                      credentials: 'include',
                      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenWA-Dashboard' },
                      body: JSON.stringify({ ids: selectedIds, action: 'delete' }),
                    });
                    window.location.reload();
                  }}
                >
                  Delete ({selectedIds.length})
                </button>
              </>
            )}
          </div>
          <div className="crm-package-grid">
            {packages.map(pkg => (
              <div key={pkg.id} className="crm-card" style={{ padding: 0, overflow: 'hidden', position: 'relative' }}>
                <input
                  type="checkbox"
                  checked={selectedIds.includes(pkg.id)}
                  onChange={e =>
                    setSelectedIds(prev =>
                      e.target.checked ? [...prev, pkg.id] : prev.filter(id => id !== pkg.id),
                    )
                  }
                  style={{ position: 'absolute', top: 10, left: 10, zIndex: 5, width: 18, height: 18, cursor: 'pointer' }}
                />
              <div
                style={{
                  height: 112,
                  background: pkg.images?.[0]
                    ? `url(${pkg.images[0]}) center/cover no-repeat`
                    : 'linear-gradient(135deg, #C89B3C 0%, #2B2B33 100%)',
                  padding: '0.85rem',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                }}
              >
                <span className="crm-badge" style={{ background: 'rgba(255,255,255,0.92)', color: '#2B2B33' }}>
                  {pkg.category}
                </span>
                <span className={`crm-badge ${pkg.isActive ? 'green' : 'red'}`}>
                  {pkg.isActive ? 'Active' : 'Inactive'}
                </span>
              </div>
              <div style={{ padding: '1rem 1.15rem', display: 'flex', flexDirection: 'column', gap: '0.75rem', flex: 1 }}>
              <div>
                <h3 className="crm-card-title">{pkg.name}</h3>
                <div className="text-muted" style={{ fontSize: '0.82rem' }}>
                  {pkg.destination} • {pkg.duration} • <code>{pkg.packageCode}</code>
                </div>
              </div>
              <div style={{ fontSize: '1.18rem', fontWeight: 800, color: '#8F6918' }}>
                {pkg.currency} {pkg.pricePerPerson.toLocaleString()}{' '}
                <span className="text-muted" style={{ fontSize: '0.78rem', fontWeight: 400 }}>
                  / person
                </span>
              </div>
              <div style={{ display: 'flex', gap: '0.4rem', marginTop: 'auto', flexWrap: 'nowrap' }}>
                <button
                  className="btn btn-secondary btn-sm"
                  title="View Package"
                  onClick={() => navigate(`/crm/packages/${pkg.id}`)}
                >
                  <Eye size={14} />
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  title="Edit Package"
                  onClick={() => {
                    setEditing(pkg);
                    setForm({
                      ...defaultForm(),
                      ...pkg,
                      inclusionsText: (pkg.inclusions || []).join('\n'),
                      exclusionsText: (pkg.exclusions || []).join('\n'),
                      durationOptions: pkg.durationOptions || [],
                      packageHighlights: {
                        transferIncluded: true,
                        stayIncluded: true,
                        mealIncluded: true,
                        sightseeingIncluded: true,
                        guideIncluded: false,
                        gstIncluded: false,
                        tcsIncluded: false,
                        ...(pkg.packageHighlights || {}),
                      },
                      itinerary: (pkg.itinerary || []).map(d => ({
                        ...d,
                        transferStopsText: (d.transferStops || []).join(', '),
                      })),
                    });
                    setModalTab('basic');
                    setExpandedDayIdx(0);
                    setShowModal(true);
                  }}
                >
                  <Edit size={14} />
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  title={pkg.isActive ? 'Deactivate' : 'Activate'}
                  onClick={() => toggleActiveMutation.mutate({ id: pkg.id, isActive: !pkg.isActive })}
                >
                  <Power size={14} />
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  title="Delete Package"
                  style={{ color: '#dc2626' }}
                  onClick={() => setDeleteTarget(pkg)}
                >
                  <Trash2 size={14} />
                </button>
              </div>
              </div>
            </div>
          ))}
        </div>
        </>
      )}

      {showModal &&
        createPortal(
          <div className="crm-modal-backdrop" onClick={() => setShowModal(false)}>
            <div className="crm-modal" style={{ maxWidth: 860 }} onClick={e => e.stopPropagation()}>
              <div className="crm-card-header">
                <h3 className="crm-card-title">{editing ? 'Edit Travel Package' : 'Create Travel Package'}</h3>
                <button className="btn-icon" onClick={() => setShowModal(false)}>
                  <X size={18} />
                </button>
              </div>

              <div className="crm-switcher-group" style={{ borderBottom: '1px solid var(--border)', paddingBottom: 10 }}>
                <button
                  type="button"
                  className={`crm-tab-btn ${modalTab === 'basic' ? 'active' : ''}`}
                  onClick={() => setModalTab('basic')}
                >
                  1. Basic &amp; Pricing
                </button>
                <button
                  type="button"
                  className={`crm-tab-btn ${modalTab === 'durations' ? 'active' : ''}`}
                  onClick={() => setModalTab('durations')}
                >
                  2. Duration Options &amp; Highlights ({(form.durationOptions || []).length})
                </button>
                <button
                  type="button"
                  className={`crm-tab-btn ${modalTab === 'itinerary' ? 'active' : ''}`}
                  onClick={() => setModalTab('itinerary')}
                >
                  3. Day-by-Day Itinerary ({(form.itinerary || []).length} Days)
                </button>
              </div>

              {modalTab === 'basic' && (
                <>
                  <div className="crm-form-grid">
                    <div>
                      <label className="form-label">Package Name *</label>
                      <input
                        className="form-control crm-input"
                        value={form.name}
                        onChange={e => setForm({ ...form, name: e.target.value })}
                        placeholder="e.g. Andaman Delight 6N/7D"
                      />
                    </div>
                    <div>
                      <label className="form-label">Destination *</label>
                      <input
                        className="form-control crm-input"
                        value={form.destination}
                        onChange={e => setForm({ ...form, destination: e.target.value })}
                        placeholder="e.g. Andaman"
                      />
                    </div>
                    <div>
                      <label className="form-label">Category</label>
                      <select
                        className="form-control crm-input"
                        value={form.category}
                        onChange={e => setForm({ ...form, category: e.target.value })}
                      >
                        {CATEGORIES.filter(c => c !== 'all').map(c => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="form-label">Duration Summary *</label>
                      <input
                        className="form-control crm-input"
                        value={form.duration}
                        onChange={e => setForm({ ...form, duration: e.target.value })}
                        placeholder="e.g. 6 Nights / 7 Days | 3N Port Blair / 2N Havelock / 1N Neil"
                      />
                    </div>
                    <div>
                      <label className="form-label">Days</label>
                      <input
                        type="number"
                        className="form-control crm-input"
                        value={form.days}
                        onChange={e => setForm({ ...form, days: e.target.value })}
                      />
                    </div>
                    <div>
                      <label className="form-label">Nights</label>
                      <input
                        type="number"
                        className="form-control crm-input"
                        value={form.nights}
                        onChange={e => setForm({ ...form, nights: e.target.value })}
                      />
                    </div>
                    <div>
                      <label className="form-label">Starting Price</label>
                      <input
                        type="number"
                        className="form-control crm-input"
                        value={form.startingPrice}
                        onChange={e => setForm({ ...form, startingPrice: e.target.value })}
                      />
                    </div>
                    <div>
                      <label className="form-label">Price Per Person</label>
                      <input
                        type="number"
                        className="form-control crm-input"
                        value={form.pricePerPerson}
                        onChange={e => setForm({ ...form, pricePerPerson: e.target.value })}
                      />
                    </div>
                    <div>
                      <label className="form-label">Hotel Category</label>
                      <input
                        className="form-control crm-input"
                        value={form.hotelCategory || ''}
                        onChange={e => setForm({ ...form, hotelCategory: e.target.value })}
                        placeholder="Standard / 3 Star / 4 Star"
                      />
                    </div>
                    <div>
                      <label className="form-label">Meals</label>
                      <input
                        className="form-control crm-input"
                        value={form.meals || ''}
                        onChange={e => setForm({ ...form, meals: e.target.value })}
                        placeholder="Breakfast & Dinner"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="form-label">Description</label>
                    <textarea
                      className="form-control crm-input"
                      rows={2}
                      value={form.description || ''}
                      onChange={e => setForm({ ...form, description: e.target.value })}
                    />
                  </div>
                  <div className="crm-form-grid">
                    <div>
                      <label className="form-label">Inclusions (one per line)</label>
                      <textarea
                        className="form-control crm-input"
                        rows={3}
                        value={form.inclusionsText || ''}
                        onChange={e => setForm({ ...form, inclusionsText: e.target.value })}
                      />
                    </div>
                    <div>
                      <label className="form-label">Exclusions (one per line)</label>
                      <textarea
                        className="form-control crm-input"
                        rows={3}
                        value={form.exclusionsText || ''}
                        onChange={e => setForm({ ...form, exclusionsText: e.target.value })}
                      />
                    </div>
                  </div>
                </>
              )}

              {modalTab === 'durations' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                      <strong>Choose Trip Duration Options (e.g. 4 days, 5 days, 6 days, 7 days)</strong>
                      <button
                        type="button"
                        className="crm-btn crm-btn-secondary"
                        onClick={() =>
                          setForm((f: any) => ({
                            ...f,
                            durationOptions: [
                              ...(f.durationOptions || []),
                              { label: `${(f.durationOptions?.length || 0) + 4} days`, days: (f.durationOptions?.length || 0) + 4, nights: (f.durationOptions?.length || 0) + 3, startingPrice: Number(f.startingPrice || 15000) },
                            ],
                          }))
                        }
                      >
                        <Plus size={14} /> Add Duration
                      </button>
                    </div>
                    {(form.durationOptions || []).length === 0 ? (
                      <p className="text-muted" style={{ fontSize: '0.84rem' }}>
                        No duration variants added yet. Click &ldquo;Add Duration&rdquo; to add options like 4 days (₹13,450), 5 days (₹16,200), 7 days (₹22,250).
                      </p>
                    ) : (
                      <div style={{ display: 'grid', gap: 8 }}>
                        <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 0.7fr 0.7fr 1.2fr 40px', gap: 8, fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                          <span>Duration Label</span>
                          <span>Days</span>
                          <span>Nights</span>
                          <span>Start From Price</span>
                          <span />
                        </div>
                        {(form.durationOptions || []).map((opt: any, idx: number) => (
                          <div key={idx} style={{ display: 'grid', gridTemplateColumns: '1.2fr 0.7fr 0.7fr 1.2fr auto', gap: 8, alignItems: 'center' }}>
                            <input
                              className="crm-input"
                              placeholder="Label (e.g. 7 days)"
                              value={opt.label}
                              onChange={e => {
                                const next = [...form.durationOptions];
                                next[idx] = { ...next[idx], label: e.target.value };
                                setForm({ ...form, durationOptions: next });
                              }}
                            />
                            <input
                              type="number"
                              className="crm-input"
                              placeholder="Days"
                              value={opt.days}
                              onChange={e => {
                                const next = [...form.durationOptions];
                                next[idx] = { ...next[idx], days: Number(e.target.value) };
                                setForm({ ...form, durationOptions: next });
                              }}
                            />
                            <input
                              type="number"
                              className="crm-input"
                              placeholder="Nights"
                              value={opt.nights}
                              onChange={e => {
                                const next = [...form.durationOptions];
                                next[idx] = { ...next[idx], nights: Number(e.target.value) };
                                setForm({ ...form, durationOptions: next });
                              }}
                            />
                            <input
                              type="number"
                              className="crm-input"
                              placeholder="Start From Price"
                              value={opt.startingPrice}
                              onChange={e => {
                                const next = [...form.durationOptions];
                                next[idx] = { ...next[idx], startingPrice: Number(e.target.value), pricePerPerson: Number(e.target.value) };
                                setForm({ ...form, durationOptions: next });
                              }}
                            />
                            <button
                              type="button"
                              className="crm-btn crm-btn-secondary"
                              style={{ color: '#dc2626' }}
                              onClick={() => {
                                const next = form.durationOptions.filter((_: any, i: number) => i !== idx);
                                setForm({ ...form, durationOptions: next });
                              }}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <strong style={{ display: 'block', marginBottom: 8 }}>Package Highlights (Included / Excluded)</strong>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))', gap: 8 }}>
                      {(
                        [
                          ['transferIncluded', 'Transfer'],
                          ['stayIncluded', 'Stay'],
                          ['mealIncluded', 'Meal'],
                          ['sightseeingIncluded', 'Sightseeing'],
                          ['guideIncluded', 'Guide'],
                          ['gstIncluded', 'GST'],
                          ['tcsIncluded', 'TCS'],
                        ] as const
                      ).map(([k, lbl]) => {
                        const checked = Boolean(form.packageHighlights?.[k]);
                        return (
                          <button
                            key={k}
                            type="button"
                            onClick={() =>
                              setForm((f: any) => ({
                                ...f,
                                packageHighlights: { ...(f.packageHighlights || {}), [k]: !checked },
                              }))
                            }
                            style={{
                              padding: '8px 10px',
                              borderRadius: 8,
                              border: checked ? '1px solid #16a34a' : '1px solid var(--border)',
                              background: checked ? 'rgba(22, 163, 74, 0.1)' : 'transparent',
                              color: 'inherit',
                              textAlign: 'left',
                              fontSize: '0.82rem',
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            {lbl}: {checked ? 'Included ✓' : 'Excluded ✗'}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {modalTab === 'itinerary' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong>Day-by-Day Itinerary, Transfers, Activities &amp; Stay</strong>
                    <button
                      type="button"
                      className="crm-btn crm-btn-secondary"
                      onClick={() => {
                        const nextDay = (form.itinerary?.length || 0) + 1;
                        setForm((f: any) => ({
                          ...f,
                          itinerary: [
                            ...(f.itinerary || []),
                            {
                              day: nextDay,
                              title: `Day-${nextDay} Sightseeing`,
                              description: '',
                              transferVehicle: 'Sedan',
                              transferFrom: '',
                              transferTo: '',
                              transferStopsText: '',
                              activities: '',
                              stayAt: '',
                              checkInTime: '08:00 AM',
                              checkOutTime: '09:00 AM',
                              hotelCategory: f.hotelCategory || 'Standard',
                              breakfastIncluded: true,
                              lunchIncluded: false,
                              dinnerIncluded: true,
                            },
                          ],
                        }));
                        setExpandedDayIdx((form.itinerary?.length || 0));
                      }}
                    >
                      <Plus size={14} /> Add Day
                    </button>
                  </div>

                  {(form.itinerary || []).length === 0 ? (
                    <p className="text-muted" style={{ fontSize: '0.84rem' }}>
                      No days added yet. Click &ldquo;Add Day&rdquo; to build Day-1, Day-2, etc. (AI will use this to answer customer questions on WhatsApp!).
                    </p>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxHeight: '52vh', overflowY: 'auto', paddingRight: 4 }}>
                      {(form.itinerary || []).map((day: any, idx: number) => {
                        const isOpen = expandedDayIdx === idx;
                        return (
                          <div key={idx} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 12 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                              <button
                                type="button"
                                onClick={() => setExpandedDayIdx(isOpen ? null : idx)}
                                style={{
                                  flex: 1,
                                  textAlign: 'left',
                                  background: 'none',
                                  border: 'none',
                                  color: 'inherit',
                                  fontWeight: 700,
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 8,
                                  cursor: 'pointer',
                                  padding: 0,
                                }}
                              >
                                {isOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                                <span>Day-{day.day || idx + 1}: {day.title || 'Untitled'}</span>
                              </button>
                              <button
                                type="button"
                                className="crm-btn crm-btn-secondary"
                                style={{ color: '#dc2626', padding: '4px 8px' }}
                                onClick={() => {
                                  const next = form.itinerary.filter((_: any, i: number) => i !== idx);
                                  setForm({ ...form, itinerary: next });
                                }}
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>

                            {isOpen && (
                              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 12 }}>
                                <div>
                                  <label className="form-label">Day Number</label>
                                  <input
                                    type="number"
                                    className="crm-input"
                                    value={day.day}
                                    onChange={e => {
                                      const next = [...form.itinerary];
                                      next[idx] = { ...next[idx], day: Number(e.target.value) };
                                      setForm({ ...form, itinerary: next });
                                    }}
                                  />
                                </div>
                                <div>
                                  <label className="form-label">Day Title *</label>
                                  <input
                                    className="crm-input"
                                    value={day.title}
                                    onChange={e => {
                                      const next = [...form.itinerary];
                                      next[idx] = { ...next[idx], title: e.target.value };
                                      setForm({ ...form, itinerary: next });
                                    }}
                                    placeholder="e.g. Arrival - Port Blair - Cellular Jail"
                                  />
                                </div>
                                <div style={{ gridColumn: '1 / -1' }}>
                                  <label className="form-label">Day Description</label>
                                  <textarea
                                    className="crm-input"
                                    rows={3}
                                    value={day.description}
                                    onChange={e => {
                                      const next = [...form.itinerary];
                                      next[idx] = { ...next[idx], description: e.target.value };
                                      setForm({ ...form, itinerary: next });
                                    }}
                                  />
                                </div>
                                <div>
                                  <label className="form-label">Transfer Vehicle</label>
                                  <input
                                    className="crm-input"
                                    value={day.transferVehicle || ''}
                                    onChange={e => {
                                      const next = [...form.itinerary];
                                      next[idx] = { ...next[idx], transferVehicle: e.target.value };
                                      setForm({ ...form, itinerary: next });
                                    }}
                                    placeholder="e.g. Sedan"
                                  />
                                </div>
                                <div>
                                  <label className="form-label">Activities</label>
                                  <input
                                    className="crm-input"
                                    value={day.activities || ''}
                                    onChange={e => {
                                      const next = [...form.itinerary];
                                      next[idx] = { ...next[idx], activities: e.target.value };
                                      setForm({ ...form, itinerary: next });
                                    }}
                                    placeholder="e.g. Arrival & Historical Experience"
                                  />
                                </div>
                                <div>
                                  <label className="form-label">Transfer From</label>
                                  <input
                                    className="crm-input"
                                    value={day.transferFrom || ''}
                                    onChange={e => {
                                      const next = [...form.itinerary];
                                      next[idx] = { ...next[idx], transferFrom: e.target.value };
                                      setForm({ ...form, itinerary: next });
                                    }}
                                    placeholder="e.g. Port Blair (Arrival)"
                                  />
                                </div>
                                <div>
                                  <label className="form-label">Transfer To</label>
                                  <input
                                    className="crm-input"
                                    value={day.transferTo || ''}
                                    onChange={e => {
                                      const next = [...form.itinerary];
                                      next[idx] = { ...next[idx], transferTo: e.target.value };
                                      setForm({ ...form, itinerary: next });
                                    }}
                                    placeholder="e.g. Port Blair"
                                  />
                                </div>
                                <div style={{ gridColumn: '1 / -1' }}>
                                  <label className="form-label">Transfer Stops (comma separated)</label>
                                  <input
                                    className="crm-input"
                                    value={day.transferStopsText ?? (day.transferStops || []).join(', ')}
                                    onChange={e => {
                                      const next = [...form.itinerary];
                                      next[idx] = { ...next[idx], transferStopsText: e.target.value };
                                      setForm({ ...form, itinerary: next });
                                    }}
                                    placeholder="e.g. Port Blair Airport, Cellular Jail, Marina Park & Sea Shore"
                                  />
                                </div>
                                <div>
                                  <label className="form-label">Stay At (Hotels)</label>
                                  <input
                                    className="crm-input"
                                    value={day.stayAt || ''}
                                    onChange={e => {
                                      const next = [...form.itinerary];
                                      next[idx] = { ...next[idx], stayAt: e.target.value };
                                      setForm({ ...form, itinerary: next });
                                    }}
                                    placeholder="e.g. Da Bay In / TGS Dine In / Runway In"
                                  />
                                </div>
                                <div>
                                  <label className="form-label">Hotel Category</label>
                                  <input
                                    className="crm-input"
                                    value={day.hotelCategory || ''}
                                    onChange={e => {
                                      const next = [...form.itinerary];
                                      next[idx] = { ...next[idx], hotelCategory: e.target.value };
                                      setForm({ ...form, itinerary: next });
                                    }}
                                    placeholder="Standard / Deluxe"
                                  />
                                </div>
                                <div>
                                  <label className="form-label">Check In Time</label>
                                  <input
                                    className="crm-input"
                                    value={day.checkInTime || ''}
                                    onChange={e => {
                                      const next = [...form.itinerary];
                                      next[idx] = { ...next[idx], checkInTime: e.target.value };
                                      setForm({ ...form, itinerary: next });
                                    }}
                                    placeholder="08:00 AM"
                                  />
                                </div>
                                <div>
                                  <label className="form-label">Check Out Time</label>
                                  <input
                                    className="crm-input"
                                    value={day.checkOutTime || ''}
                                    onChange={e => {
                                      const next = [...form.itinerary];
                                      next[idx] = { ...next[idx], checkOutTime: e.target.value };
                                      setForm({ ...form, itinerary: next });
                                    }}
                                    placeholder="09:00 AM"
                                  />
                                </div>
                                <div style={{ gridColumn: '1 / -1', display: 'flex', gap: 16, flexWrap: 'wrap', paddingTop: 4 }}>
                                  {(
                                    [
                                      ['breakfastIncluded', 'Breakfast Included'],
                                      ['lunchIncluded', 'Lunch Included'],
                                      ['dinnerIncluded', 'Dinner Included'],
                                    ] as const
                                  ).map(([mk, ml]) => (
                                    <label key={mk} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.84rem' }}>
                                      <input
                                        type="checkbox"
                                        checked={Boolean(day[mk])}
                                        onChange={e => {
                                          const next = [...form.itinerary];
                                          next[idx] = { ...next[idx], [mk]: e.target.checked };
                                          setForm({ ...form, itinerary: next });
                                        }}
                                      />
                                      {ml}
                                    </label>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
                <button className="btn btn-secondary" onClick={() => setShowModal(false)}>
                  Cancel
                </button>
                <button className="btn btn-primary" onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
                  {saveMutation.isPending ? 'Saving...' : 'Save Package'}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {deleteTarget &&
        createPortal(
          <div className="crm-modal-backdrop" onClick={() => setDeleteTarget(null)}>
            <div className="crm-modal" style={{ maxWidth: 440 }} onClick={e => e.stopPropagation()}>
              <div className="crm-card-header">
                <h3 className="crm-card-title" style={{ color: '#dc2626' }}>
                  Delete Travel Package?
                </h3>
                <button className="btn-icon" onClick={() => setDeleteTarget(null)}>
                  <X size={18} />
                </button>
              </div>
              <p style={{ margin: 0, fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
                Are you sure you want to delete <strong>{deleteTarget.name}</strong> ({deleteTarget.destination})?
                This package will be removed from the active list.
              </p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 8 }}>
                <button type="button" className="btn btn-secondary" onClick={() => setDeleteTarget(null)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ background: '#dc2626', color: '#fff', border: 'none' }}
                  disabled={deleteMutation.isPending}
                  onClick={() => deleteMutation.mutate(deleteTarget.id)}
                >
                  {deleteMutation.isPending ? 'Deleting...' : 'Yes, Delete Package'}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
