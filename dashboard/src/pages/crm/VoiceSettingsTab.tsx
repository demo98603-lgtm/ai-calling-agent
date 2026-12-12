import React, { useEffect, useState } from 'react';
import {
  Bot,
  Clock,
  Cpu,
  Globe,
  MessageSquare,
  PhoneForwarded,
  Play,
  RotateCcw,
  Save,
  ShieldCheck,
  Sliders,
  Sparkles,
  User,
  Volume2,
} from 'lucide-react';

export interface VoiceSettingsData {
  agentName: string;
  provider: 'bolna' | 'twilio' | 'plivo';
  voiceId: string;
  voiceName: string;
  speakingSpeed: number;
  greetingMessage: string;
  businessInfo?: string;
  workingHoursStart: string;
  workingHoursEnd: string;
  timezone?: string;
  maxCallDurationSeconds: number;
  recordingConsentRequired: boolean;
  recordingConsentPrompt?: string;
  autoTransferOnLowConfidence?: boolean;
  dndCheckEnabled: boolean;
  isActive?: boolean;
  supportedLanguages?: string[];
  extraConfig?: Record<string, unknown> | null;
  updatedAt?: string | null;
}

interface ProviderHealth {
  provider: string;
  ok: boolean;
  details?: string;
}

interface VoiceSettingsTabProps {
  settings: VoiceSettingsData;
  onChange: (next: VoiceSettingsData) => void;
  onSave: (e: React.FormEvent) => Promise<void>;
  onStatusMessage: (msg: string) => void;
}

type SectionKey =
  | 'profile'
  | 'providers'
  | 'voice'
  | 'intelligence'
  | 'greetings'
  | 'behaviour'
  | 'hours'
  | 'handoff'
  | 'compliance'
  | 'playground';

const SECTIONS: Array<{ key: SectionKey; label: string; icon: React.ReactNode }> = [
  { key: 'profile', label: 'Agent Profile', icon: <User size={15} /> },
  { key: 'providers', label: 'AI Providers', icon: <Cpu size={15} /> },
  { key: 'voice', label: 'Voice & Language', icon: <Volume2 size={15} /> },
  { key: 'intelligence', label: 'Conversation AI', icon: <Sparkles size={15} /> },
  { key: 'greetings', label: 'Greeting Messages', icon: <MessageSquare size={15} /> },
  { key: 'behaviour', label: 'Call Behaviour', icon: <Sliders size={15} /> },
  { key: 'hours', label: 'Working Hours', icon: <Clock size={15} /> },
  { key: 'handoff', label: 'Human Handoff', icon: <PhoneForwarded size={15} /> },
  { key: 'compliance', label: 'Compliance & Privacy', icon: <ShieldCheck size={15} /> },
  { key: 'playground', label: 'Test AI Agent', icon: <Play size={15} /> },
];

export const VoiceSettingsTab: React.FC<VoiceSettingsTabProps> = ({
  settings,
  onChange,
  onSave,
  onStatusMessage,
}) => {
  const [section, setSection] = useState<SectionKey>('profile');
  const [providers, setProviders] = useState<ProviderHealth[]>([]);
  const [saving, setSaving] = useState(false);
  const [greetLang, setGreetLang] = useState<'gu' | 'hi' | 'en'>('gu');

  // Playground state
  const [testLang, setTestLang] = useState<'gu' | 'hi' | 'en'>('en');
  const [testInput, setTestInput] = useState('');
  const [testReply, setTestReply] = useState('');
  const [testLoading, setTestLoading] = useState(false);
  const [voiceLoading, setVoiceLoading] = useState(false);
  const audioRef = React.useRef<HTMLAudioElement | null>(null);

  const SARVAM_VOICES = [
    { id: 'priya', label: 'Priya (Female, BDE / Natural)' },
    { id: 'ritu', label: 'Ritu (Female, Expressive)' },
    { id: 'neha', label: 'Neha (Female, Friendly)' },
    { id: 'pooja', label: 'Pooja (Female, Soft)' },
    { id: 'anushka', label: 'Anushka (Female, Warm)' },
    { id: 'manisha', label: 'Manisha (Female, Calm)' },
    { id: 'vidya', label: 'Vidya (Female, Clear)' },
    { id: 'aditya', label: 'Aditya (Male, Conversational)' },
    { id: 'rahul', label: 'Rahul (Male, Friendly)' },
    { id: 'rohan', label: 'Rohan (Male, Natural)' },
    { id: 'abhilash', label: 'Abhilash (Male, Professional)' },
    { id: 'karun', label: 'Karun (Male, Warm)' },
    { id: 'hitesh', label: 'Hitesh (Male, Clear)' },
    { id: 'arya', label: 'Arya (Neutral)' },
  ];

  const extra = (settings.extraConfig || {}) as Record<string, any>;
  const setExtra = (patch: Record<string, unknown>) => {
    onChange({
      ...settings,
      extraConfig: { ...extra, ...patch },
    });
  };

  useEffect(() => {
    fetch('/api/voice/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.providers) setProviders(d.providers);
      })
      .catch(() => undefined);
  }, []);

  const handleSaveClick = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave(e);
    } finally {
      setSaving(false);
    }
  };

  const handleTestGemini = async (msgOverride?: string) => {
    const msg = (msgOverride ?? testInput).trim();
    if (!msg) return;
    setTestLoading(true);
    setTestReply('');
    try {
      const res = await fetch('/api/voice/settings/test-gemini', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenWA-Dashboard' },
        body: JSON.stringify({
          message: msg,
          language: testLang,
          systemPrompt: extra.systemPrompt,
          personaMode: (extra.personaMode as string) || 'jarvis_bde',
        }),
      });
      const data = await res.json();
      if (data.ok) {
        setTestReply(data.reply || '(Empty response)');
      } else {
        setTestReply(`Error: ${data.error || 'Failed to test Gemini'}`);
      }
    } catch (err) {
      setTestReply(`Error: ${(err as Error).message}`);
    } finally {
      setTestLoading(false);
    }
  };

  const handleTestSarvam = async (textToSpeak: string) => {
    setVoiceLoading(true);
    const chosenSpeaker = (extra.sarvamSpeaker as string) || 'priya';
    const chosenPace = settings.speakingSpeed || 1.0;
    try {
      const res = await fetch('/api/voice/settings/test-sarvam', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenWA-Dashboard' },
        body: JSON.stringify({
          text:
            textToSpeak ||
            'Hi, I am Priya calling on behalf of Jarvis Technolabs. Is this the right time to talk?',
          language: testLang,
          speaker: chosenSpeaker,
          pace: chosenPace,
        }),
      });
      const data = await res.json();
      if (data.ok && data.audioBase64) {
        if (audioRef.current) {
          audioRef.current.pause();
          audioRef.current = null;
        }
        const audio = new Audio(`data:audio/wav;base64,${data.audioBase64}`);
        audioRef.current = audio;
        await audio.play();
        onStatusMessage(`Playing Sarvam voice: ${data.speaker || chosenSpeaker} (${chosenPace.toFixed(1)}x).`);
      } else {
        onStatusMessage(data.error || 'Sarvam AI voice test failed.');
      }
    } catch (err) {
      onStatusMessage((err as Error).message);
    } finally {
      setVoiceLoading(false);
    }
  };

  const greetings = (extra.greetings || {}) as Record<string, string>;

  return (
    <form onSubmit={handleSaveClick} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Premium Header */}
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
            AI Agent Settings
          </h2>
          <div style={{ fontSize: 13, color: '#64748b', marginTop: 2 }}>
            Configure your AI calling agent, voice, intelligence, and conversation behaviour.
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {providers.map((p) => (
            <span
              key={p.provider}
              style={{
                padding: '4px 10px',
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 600,
                background: p.ok ? '#ecfdf5' : '#fef2f2',
                color: p.ok ? '#047857' : '#b91c1c',
                border: `1px solid ${p.ok ? '#a7f3d0' : '#fecaca'}`,
                textTransform: 'capitalize',
              }}
            >
              {p.provider}: {p.details || (p.ok ? 'Connected' : 'Disconnected')}
            </span>
          ))}
          <button
            type="button"
            onClick={() => {
              if (window.confirm('Reset settings to approved defaults?')) {
                onChange({
                  ...settings,
                  agentName: 'Aarav - Jainam Travel Assistant',
                  speakingSpeed: 1.0,
                  workingHoursStart: '09:00',
                  workingHoursEnd: '21:00',
                  timezone: 'Asia/Kolkata',
                  maxCallDurationSeconds: 900,
                  dndCheckEnabled: true,
                  recordingConsentRequired: true,
                });
                onStatusMessage('Reset to defaults (click Save Changes to persist).');
              }
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '8px 12px',
              borderRadius: 8,
              border: '1px solid #cbd5e1',
              background: '#fff',
              color: '#475569',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <RotateCcw size={14} />
            Reset
          </button>
          <button
            type="submit"
            disabled={saving}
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
            <Save size={14} />
            {saving ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </div>

      {/* Main 2-Column Layout */}
      <div style={{ display: 'grid', gridTemplateColumns: '230px 1fr', gap: 16, alignItems: 'start' }}>
        {/* Left Navigation */}
        <div
          style={{
            background: '#fff',
            border: '1px solid #e2e8f0',
            borderRadius: 12,
            padding: 8,
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
          }}
        >
          {SECTIONS.map((s) => (
            <button
              key={s.key}
              type="button"
              onClick={() => setSection(s.key)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '9px 12px',
                borderRadius: 8,
                border: 'none',
                textAlign: 'left',
                fontSize: 13,
                fontWeight: section === s.key ? 600 : 500,
                background: section === s.key ? '#eff6ff' : 'transparent',
                color: section === s.key ? '#1d4ed8' : '#334155',
                cursor: 'pointer',
              }}
            >
              {s.icon}
              {s.label}
            </button>
          ))}
        </div>

        {/* Right Panel */}
        <div
          style={{
            background: '#fff',
            border: '1px solid #e2e8f0',
            borderRadius: 12,
            padding: 20,
            display: 'grid',
            gap: 14,
          }}
        >
          {section === 'profile' && (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                <h3 style={{ margin: 0, fontSize: 16, color: '#0f172a' }}>Agent Profile</h3>
                <button
                  type="button"
                  onClick={() => {
                    onChange({
                      ...settings,
                      agentName: 'Priya - Jarvis Technolabs BDE',
                      businessInfo:
                        'Jarvis Technolabs — Digital Transformation & Technology Company (9+ years): AI & Automation, Custom Software, Web & Mobile Apps, Product Engineering, Cloud Solutions.',
                      greetingMessage:
                        'Hi, I am Priya, an AI Business Development Executive calling on behalf of Jarvis Technolabs. Is this the right time to talk?',
                      extraConfig: {
                        ...extra,
                        personaMode: 'jarvis_bde',
                        sarvamSpeaker: 'priya',
                        personality: 'Professional',
                        communicationStyle: 'Warm and Friendly',
                      },
                    });
                    onStatusMessage('Loaded Priya (Jarvis Technolabs BDE) preset — click Save Changes to apply.');
                  }}
                  style={{
                    padding: '6px 12px',
                    borderRadius: 6,
                    border: '1px solid #bfdbfe',
                    background: '#eff6ff',
                    color: '#1d4ed8',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Load Priya (Jarvis Technolabs BDE)
                </button>
              </div>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Conversation Persona Mode
                <select
                  value={(extra.personaMode as string) || 'jarvis_bde'}
                  onChange={(e) => setExtra({ personaMode: e.target.value })}
                  style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1' }}
                >
                  <option value="jarvis_bde">Jarvis Technolabs — Business Development Executive (Priya)</option>
                  <option value="travel">Jainam Tours &amp; Travellers — Travel Consultant</option>
                </select>
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                AI Agent Name
                <input
                  type="text"
                  value={settings.agentName}
                  onChange={(e) => onChange({ ...settings, agentName: e.target.value })}
                  style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                />
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Company &amp; Business Description
                <textarea
                  rows={3}
                  value={settings.businessInfo || ''}
                  onChange={(e) => onChange({ ...settings, businessInfo: e.target.value })}
                  style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                />
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <label style={{ fontSize: 13, fontWeight: 600 }}>
                  Agent Personality
                  <select
                    value={extra.personality || 'Premium Travel Consultant'}
                    onChange={(e) => setExtra({ personality: e.target.value })}
                    style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1' }}
                  >
                    <option>Professional</option>
                    <option>Friendly</option>
                    <option>Helpful</option>
                    <option>Conversational</option>
                    <option>Premium Travel Consultant</option>
                  </select>
                </label>
                <label style={{ fontSize: 13, fontWeight: 600 }}>
                  Communication Style
                  <select
                    value={extra.communicationStyle || 'Warm and Friendly'}
                    onChange={(e) => setExtra({ communicationStyle: e.target.value })}
                    style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1' }}
                  >
                    <option>Natural</option>
                    <option>Professional</option>
                    <option>Warm and Friendly</option>
                    <option>Concise</option>
                    <option>Persuasive but not pushy</option>
                  </select>
                </label>
              </div>
            </>
          )}

          {section === 'providers' && (
            <>
              <h3 style={{ margin: 0, fontSize: 16, color: '#0f172a' }}>AI Provider Configuration</h3>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Active Telephony Provider
                <select
                  value={settings.provider}
                  onChange={(e) => onChange({ ...settings, provider: e.target.value as VoiceSettingsData['provider'] })}
                  style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1' }}
                >
                  <option value="twilio">Twilio (Active)</option>
                  <option value="bolna">Bolna AI</option>
                  <option value="plivo">Plivo</option>
                </select>
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Gemini System Prompt Override (Optional)
                <textarea
                  rows={5}
                  placeholder="Leave blank to use the built-in Jainam Tours & Travellers travel consultant prompt..."
                  value={extra.systemPrompt || ''}
                  onChange={(e) => setExtra({ systemPrompt: e.target.value })}
                  style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                />
              </label>
              <div style={{ fontSize: 12, color: '#64748b' }}>
                API keys (`GEMINI_API_KEY`, `SARVAM_API_KEY`, `TWILIO_AUTH_TOKEN`) are securely managed via server environment variables and never exposed to the browser.
              </div>
            </>
          )}

          {section === 'voice' && (
            <>
              <h3 style={{ margin: 0, fontSize: 16, color: '#0f172a' }}>Voice &amp; Language Settings</h3>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <label style={{ fontSize: 13, fontWeight: 600 }}>
                  Sarvam AI Speaker
                  <select
                    value={(extra.sarvamSpeaker as string) || 'priya'}
                    onChange={(e) => setExtra({ sarvamSpeaker: e.target.value })}
                    style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1' }}
                  >
                    {SARVAM_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label style={{ fontSize: 13, fontWeight: 600 }}>
                  Speaking Speed ({settings.speakingSpeed.toFixed(1)}x)
                  <input
                    type="range"
                    min="0.7"
                    max="1.3"
                    step="0.1"
                    value={settings.speakingSpeed}
                    onChange={(e) => onChange({ ...settings, speakingSpeed: Number(e.target.value) })}
                    style={{ width: '100%', marginTop: 10 }}
                  />
                </label>
              </div>
              <button
                type="button"
                onClick={() =>
                  void handleTestSarvam(
                    settings.greetingMessage ||
                      'Hi, I am Priya calling on behalf of Jarvis Technolabs. Is this the right time to talk?',
                  )
                }
                disabled={voiceLoading}
                style={{
                  width: 'fit-content',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '8px 14px',
                  borderRadius: 8,
                  border: '1px solid #cbd5e1',
                  background: '#f8fafc',
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                <Volume2 size={14} />
                {voiceLoading ? 'Generating...' : 'Test Sarvam Voice'}
              </button>
            </>
          )}

          {section === 'intelligence' && (
            <>
              <h3 style={{ margin: 0, fontSize: 16, color: '#0f172a' }}>Conversation Intelligence</h3>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <label style={{ fontSize: 13, fontWeight: 600 }}>
                  Response Length
                  <select
                    value={extra.responseLength || 'Short'}
                    onChange={(e) => setExtra({ responseLength: e.target.value })}
                    style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1' }}
                  >
                    <option>Very Short</option>
                    <option>Short</option>
                    <option>Balanced</option>
                    <option>Detailed</option>
                  </select>
                </label>
                <label style={{ fontSize: 13, fontWeight: 600 }}>
                  Silence Retries
                  <input
                    type="number"
                    min={1}
                    max={5}
                    value={extra.silenceRetries ?? 2}
                    onChange={(e) => setExtra({ silenceRetries: Number(e.target.value) })}
                    style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                  />
                </label>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={extra.allowBargeIn ?? true}
                  onChange={(e) => setExtra({ allowBargeIn: e.target.checked })}
                />
                Allow Customer Interruption (Barge-In)
              </label>
            </>
          )}

          {section === 'greetings' && (
            <>
              <h3 style={{ margin: 0, fontSize: 16, color: '#0f172a' }}>Greeting Messages</h3>
              <div style={{ display: 'flex', gap: 8 }}>
                {(['gu', 'hi', 'en'] as const).map((l) => (
                  <button
                    key={l}
                    type="button"
                    onClick={() => setGreetLang(l)}
                    style={{
                      padding: '6px 12px',
                      borderRadius: 6,
                      border: '1px solid #cbd5e1',
                      background: greetLang === l ? '#0f172a' : '#fff',
                      color: greetLang === l ? '#fff' : '#0f172a',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    <Globe size={12} style={{ marginRight: 4 }} />
                    {l === 'gu' ? 'Gujarati' : l === 'hi' ? 'Hindi' : 'English'}
                  </button>
                ))}
              </div>
              <textarea
                rows={4}
                value={greetings[greetLang] ?? settings.greetingMessage}
                onChange={(e) => {
                  const nextGreetings = { ...greetings, [greetLang]: e.target.value };
                  if (greetLang === 'en') {
                    onChange({
                      ...settings,
                      greetingMessage: e.target.value,
                      extraConfig: { ...extra, greetings: nextGreetings },
                    });
                  } else {
                    setExtra({ greetings: nextGreetings });
                  }
                }}
                style={{ width: '100%', padding: 10, borderRadius: 8, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
              />
            </>
          )}

          {section === 'behaviour' && (
            <>
              <h3 style={{ margin: 0, fontSize: 16, color: '#0f172a' }}>Call Behaviour</h3>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Max Call Duration (seconds)
                <input
                  type="number"
                  min={60}
                  max={3600}
                  value={settings.maxCallDurationSeconds}
                  onChange={(e) => onChange({ ...settings, maxCallDurationSeconds: Number(e.target.value) })}
                  style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                />
              </label>
            </>
          )}

          {section === 'hours' && (
            <>
              <h3 style={{ margin: 0, fontSize: 16, color: '#0f172a' }}>Working Hours</h3>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Timezone
                <input
                  type="text"
                  value={settings.timezone || 'Asia/Kolkata'}
                  onChange={(e) => onChange({ ...settings, timezone: e.target.value })}
                  style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                />
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <label style={{ fontSize: 13, fontWeight: 600 }}>
                  Start Time
                  <input
                    type="time"
                    value={settings.workingHoursStart}
                    onChange={(e) => onChange({ ...settings, workingHoursStart: e.target.value })}
                    style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                  />
                </label>
                <label style={{ fontSize: 13, fontWeight: 600 }}>
                  End Time
                  <input
                    type="time"
                    value={settings.workingHoursEnd}
                    onChange={(e) => onChange({ ...settings, workingHoursEnd: e.target.value })}
                    style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                  />
                </label>
              </div>
            </>
          )}

          {section === 'handoff' && (
            <>
              <h3 style={{ margin: 0, fontSize: 16, color: '#0f172a' }}>Human Handoff</h3>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={settings.autoTransferOnLowConfidence ?? true}
                  onChange={(e) => onChange({ ...settings, autoTransferOnLowConfidence: e.target.checked })}
                />
                Enable Human Transfer on Low Confidence / Customer Request
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Transfer Phone Number (E.164)
                <input
                  type="text"
                  placeholder="+919876543210"
                  value={extra.transferPhone || ''}
                  onChange={(e) => setExtra({ transferPhone: e.target.value })}
                  style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                />
              </label>
            </>
          )}

          {section === 'compliance' && (
            <>
              <h3 style={{ margin: 0, fontSize: 16, color: '#0f172a' }}>Compliance &amp; Privacy</h3>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={settings.dndCheckEnabled}
                  onChange={(e) => onChange({ ...settings, dndCheckEnabled: e.target.checked })}
                />
                Enforce DND &amp; Customer Opt-Out Restrictions
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={settings.recordingConsentRequired}
                  onChange={(e) => onChange({ ...settings, recordingConsentRequired: e.target.checked })}
                />
                Require Call Recording Disclosure
              </label>
            </>
          )}

          {section === 'playground' && (
            <>
              <h3 style={{ margin: 0, fontSize: 16, color: '#0f172a' }}>Test AI Agent Playground</h3>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <select
                  value={testLang}
                  onChange={(e) => setTestLang(e.target.value as 'gu' | 'hi' | 'en')}
                  style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
                >
                  <option value="en">English</option>
                  <option value="gu">Gujarati</option>
                  <option value="hi">Hindi</option>
                </select>
                <select
                  value={(extra.sarvamSpeaker as string) || 'priya'}
                  onChange={(e) => setExtra({ sarvamSpeaker: e.target.value })}
                  style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
                >
                  {SARVAM_VOICES.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
                {((extra.personaMode as string) === 'travel'
                  ? ['Dubai 5 days', 'We are 4 people', 'Budget is 50,000', 'Talk to human']
                  : [
                      'Yes, good time to talk',
                      'We need AI development',
                      'I want to speak with founder',
                      'I am busy right now',
                    ]
                ).map((sc) => (
                  <button
                    key={sc}
                    type="button"
                    onClick={() => {
                      setTestInput(sc);
                      void handleTestGemini(sc);
                    }}
                    style={{
                      padding: '6px 10px',
                      borderRadius: 6,
                      border: '1px solid #cbd5e1',
                      background: '#f8fafc',
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    {sc}
                  </button>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  type="text"
                  placeholder="Enter test customer message..."
                  value={testInput}
                  onChange={(e) => setTestInput(e.target.value)}
                  style={{ flex: 1, padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
                />
                <button
                  type="button"
                  onClick={() => void handleTestGemini()}
                  disabled={testLoading}
                  style={{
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
                  {testLoading ? 'Thinking...' : 'Test Gemini'}
                </button>
              </div>
              {testReply && (
                <div style={{ padding: 12, borderRadius: 8, background: '#eff6ff', border: '1px solid #bfdbfe', fontSize: 13 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#1d4ed8' }}>
                      <Bot size={14} /> AI Response
                    </strong>
                    <button
                      type="button"
                      onClick={() => void handleTestSarvam(testReply)}
                      disabled={voiceLoading}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '4px 10px',
                        borderRadius: 6,
                        border: '1px solid #bfdbfe',
                        background: '#fff',
                        color: '#1d4ed8',
                        fontSize: 12,
                        cursor: 'pointer',
                      }}
                    >
                      <Volume2 size={12} />
                      Hear Voice
                    </button>
                  </div>
                  <div style={{ color: '#0f172a' }}>{testReply}</div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </form>
  );
};
