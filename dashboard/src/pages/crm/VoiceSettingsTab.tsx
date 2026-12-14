import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Bot,
  CheckCircle2,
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

interface SttStatusInfo {
  sttProvider: 'twilio_gather' | 'sarvam_saaras';
  sarvamSttEnabled: boolean;
  sarvamSttConfigured: boolean;
  activeForCalls: boolean;
  model: string;
  estimatedAudioMinutesUsed: number;
  maxAudioMinutes: number;
  limitReached: boolean;
  blockedReason: string | null;
  lastErrorMessage?: string | null;
  usageDisclaimer?: string;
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

type SarvamTtsModel = 'bulbul:v3' | 'bulbul:v4-flash';

const SARVAM_MODELS: Array<{ id: SarvamTtsModel; label: string; badge: string }> = [
  { id: 'bulbul:v3', label: 'Bulbul V3 — Stable Default (Priya)', badge: 'Stable Default' },
  { id: 'bulbul:v4-flash', label: 'Bulbul V4 Flash — Experimental (Gujarati / Hindi / English)', badge: 'Experimental' },
];

const SARVAM_V3_VOICES = [
  { id: 'priya', label: 'Priya (Female, BDE / Natural — Recommended for Gujarati)' },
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

export const SARVAM_V4_VERIFIED_PRESETS: Array<{
  id: string;
  label: string;
  lang: 'gu' | 'hi' | 'en';
  compatLabel: string;
}> = [
  {
    id: 'pooja_gu_conversational',
    label: 'Pooja (Gujarati, Conversational — Live Verified)',
    lang: 'gu',
    compatLabel: 'Gujarati (gu-IN)',
  },
  {
    id: 'pooja_gu_customer',
    label: 'Pooja (Gujarati, Customer Care — Live Verified)',
    lang: 'gu',
    compatLabel: 'Gujarati (gu-IN)',
  },
  {
    id: 'simran_en_customer',
    label: 'Simran (English — Live Verified)',
    lang: 'en',
    compatLabel: 'English (en-IN)',
  },
  {
    id: 'kavya_hi_conversational',
    label: 'Kavya (Hindi — Live Verified)',
    lang: 'hi',
    compatLabel: 'Hindi (hi-IN)',
  },
];

export const GUJARATI_V4_UNVERIFIED_NOTICE = 'Gujarati V4 voice not yet verified. Please use Bulbul V3 + Priya.';

const V4_PERSONA_FORMAT_RE = /^[a-z][a-z0-9]{1,29}_(gu|hi|en|enhi)_[a-z][a-z0-9]{1,29}$/i;

export const VoiceSettingsTab: React.FC<VoiceSettingsTabProps> = ({
  settings,
  onChange,
  onSave,
  onStatusMessage,
}) => {
  const [section, setSection] = useState<SectionKey>('profile');
  const [providers, setProviders] = useState<ProviderHealth[]>([]);
  const [sttStatus, setSttStatus] = useState<SttStatusInfo | null>(null);
  const [saving, setSaving] = useState(false);
  const [greetLang, setGreetLang] = useState<'gu' | 'hi' | 'en'>('gu');

  // Playground & preview state
  const [testLang, setTestLang] = useState<'gu' | 'hi' | 'en'>('en');
  const [testInput, setTestInput] = useState('');
  const [testReply, setTestReply] = useState('');
  const [testLoading, setTestLoading] = useState(false);
  const [voiceLoading, setVoiceLoading] = useState(false);
  const [customV4Mode, setCustomV4Mode] = useState(false);
  const [voiceBanner, setVoiceBanner] = useState<{
    type: 'success' | 'error';
    text: string;
    availableSpeakers?: string[];
  } | null>(null);
  const audioRef = React.useRef<HTMLAudioElement | null>(null);

  const extra = (settings.extraConfig || {}) as Record<string, any>;
  const activeModel: SarvamTtsModel = extra.sarvamModel === 'bulbul:v4-flash' ? 'bulbul:v4-flash' : 'bulbul:v3';
  const v3VoiceSet = new Set(SARVAM_V3_VOICES.map((v) => v.id));
  const v4PresetSet = new Set(SARVAM_V4_VERIFIED_PRESETS.map((p) => p.id));
  const hasVerifiedGujaratiV4 = SARVAM_V4_VERIFIED_PRESETS.some((p) => p.compatLabel.includes('gu-IN'));
  const rawSpeaker = String(extra.sarvamSpeaker || '').trim();
  const isCustomV4Selected =
    activeModel === 'bulbul:v4-flash' && (customV4Mode || (Boolean(rawSpeaker) && !v4PresetSet.has(rawSpeaker.toLowerCase())));
  const activeSpeaker =
    activeModel === 'bulbul:v4-flash'
      ? isCustomV4Selected
        ? rawSpeaker.toLowerCase()
        : v3VoiceSet.has(rawSpeaker.toLowerCase()) || !rawSpeaker || !v4PresetSet.has(rawSpeaker.toLowerCase())
          ? 'simran_en_customer'
          : rawSpeaker.toLowerCase()
      : v3VoiceSet.has(rawSpeaker.toLowerCase())
        ? rawSpeaker.toLowerCase()
        : 'priya';

  const activeV4Preset = SARVAM_V4_VERIFIED_PRESETS.find((p) => p.id === activeSpeaker);

  const setExtra = (patch: Record<string, unknown>) => {
    onChange({
      ...settings,
      extraConfig: { ...extra, ...patch },
    });
  };

  const handleModelChange = (nextModel: SarvamTtsModel) => {
    setVoiceBanner(null);
    if (nextModel === 'bulbul:v4-flash') {
      setCustomV4Mode(false);
      setExtra({
        sarvamModel: 'bulbul:v4-flash',
        sarvamSpeaker: 'simran_en_customer',
      });
      setTestLang('en');
    } else {
      setCustomV4Mode(false);
      setExtra({
        sarvamModel: 'bulbul:v3',
        sarvamSpeaker: v3VoiceSet.has(rawSpeaker.toLowerCase()) ? rawSpeaker.toLowerCase() : 'priya',
      });
    }
  };

  const getLanguageCompatText = (speakerId: string): string => {
    const preset = SARVAM_V4_VERIFIED_PRESETS.find((p) => p.id === speakerId);
    if (preset) return `Compatible & Live Verified: ${preset.compatLabel}`;
    const m = speakerId.match(/^[a-z0-9]+_([a-z]+)_[a-z0-9]+$/i);
    if (!m) return 'Expected persona format: <name>_<language>_<style> (example: kavya_hi_conversational)';
    const tag = m[1].toLowerCase();
    if (tag === 'gu') return GUJARATI_V4_UNVERIFIED_NOTICE;
    if (tag === 'hi') return 'Compatible: Hindi (hi-IN) · Custom persona (must be verified via Test Voice)';
    if (tag === 'en') return 'Compatible: Indian English (en-IN) · Custom persona (must be verified via Test Voice)';
    if (tag === 'enhi') return 'Compatible: English (en-IN) & Hindi (hi-IN) · Custom persona (must be verified via Test Voice)';
    return `Language tag "_${tag}_" is not in supported agent languages (gu, hi, en, enhi).`;
  };

  useEffect(() => {
    fetch('/api/voice/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.providers) setProviders(d.providers);
        if (d?.stt) setSttStatus(d.stt);
      })
      .catch(() => undefined);
  }, []);

  const handleSaveClick = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setVoiceBanner(null);
    try {
      await onSave(e);
      setVoiceBanner({
        type: 'success',
        text: `Settings saved (${activeModel} · ${activeSpeaker}).`,
      });
    } catch (err) {
      setVoiceBanner({
        type: 'error',
        text: (err as Error).message || 'Failed to save AI Voice Agent settings.',
      });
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
    setVoiceBanner(null);
    const chosenModel = activeModel;
    const chosenSpeaker = activeSpeaker;
    const chosenPace = settings.speakingSpeed || 1.0;

    if (chosenModel === 'bulbul:v4-flash' && testLang === 'gu' && !hasVerifiedGujaratiV4) {
      setVoiceBanner({ type: 'error', text: GUJARATI_V4_UNVERIFIED_NOTICE });
      onStatusMessage(GUJARATI_V4_UNVERIFIED_NOTICE);
      setVoiceLoading(false);
      return;
    }

    if (chosenModel === 'bulbul:v4-flash' && (!chosenSpeaker || !V4_PERSONA_FORMAT_RE.test(chosenSpeaker))) {
      const msg = !chosenSpeaker
        ? 'Enter a Bulbul V4 Flash persona ID (<name>_<language>_<style>) or select a verified preset.'
        : 'Invalid Bulbul V4 Flash persona ID. Use <name>_<language>_<style> format (e.g. kavya_hi_conversational or simran_en_customer).';
      setVoiceBanner({ type: 'error', text: msg });
      onStatusMessage(msg);
      setVoiceLoading(false);
      return;
    }

    const defaultSampleByLang: Record<'gu' | 'hi' | 'en', string> = {
      gu: 'નમસ્તે! હું જૈનમ ટુર્સ એન્ડ ટ્રાવેલ્સ તરફથી વાત કરી રહી છું. તમને કયા ટુર પેકેજમાં રસ છે?',
      hi: 'नमस्ते! मैं जैनम टूर्स एंड ट्रैवल्स की ओर से बात कर रही हूँ। आप किस यात्रा पैकेज के बारे में जानना चाहते हैं?',
      en:
        settings.greetingMessage ||
        'Hi, I am Priya calling on behalf of Jarvis Technolabs. Is this the right time to talk?',
    };

    try {
      const res = await fetch('/api/voice/settings/test-sarvam', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenWA-Dashboard' },
        body: JSON.stringify({
          text: textToSpeak || defaultSampleByLang[testLang],
          language: testLang,
          model: chosenModel,
          speaker: chosenSpeaker,
          pace: chosenPace,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok && data.audioBase64) {
        if (audioRef.current) {
          audioRef.current.pause();
          audioRef.current = null;
        }
        const audio = new Audio(`data:audio/wav;base64,${data.audioBase64}`);
        audioRef.current = audio;
        await audio.play();
        const msg = `Playing ${data.model || chosenModel} · ${data.speaker || chosenSpeaker} (${data.language || testLang}, ${chosenPace.toFixed(1)}x).`;
        setVoiceBanner({ type: 'success', text: msg });
        onStatusMessage(msg);
      } else {
        const errMsg = data?.error || data?.message || 'Sarvam AI voice test failed.';
        const speakers = Array.isArray(data?.availableSpeakers) ? (data.availableSpeakers as string[]) : undefined;
        setVoiceBanner({ type: 'error', text: errMsg, availableSpeakers: speakers });
        onStatusMessage(errMsg);
      }
    } catch (err) {
      const errMsg = (err as Error).message || 'Sarvam AI voice test failed.';
      setVoiceBanner({ type: 'error', text: errMsg });
      onStatusMessage(errMsg);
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
                setCustomV4Mode(false);
                setVoiceBanner(null);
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
                  extraConfig: {
                    ...extra,
                    sarvamModel: 'bulbul:v3',
                    sarvamSpeaker: 'priya',
                  },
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
                        sarvamModel: 'bulbul:v3',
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
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <h3 style={{ margin: 0, fontSize: 16, color: '#0f172a' }}>Voice &amp; Language Settings</h3>
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    padding: '4px 10px',
                    borderRadius: 999,
                    background: activeModel === 'bulbul:v4-flash' ? '#fef3c7' : '#eff6ff',
                    color: activeModel === 'bulbul:v4-flash' ? '#92400e' : '#1d4ed8',
                    border: `1px solid ${activeModel === 'bulbul:v4-flash' ? '#fde68a' : '#bfdbfe'}`,
                  }}
                >
                  Active ({activeModel === 'bulbul:v4-flash' ? 'Experimental' : 'Stable Default'}): {activeModel} ·{' '}
                  {activeSpeaker || 'custom'}
                </span>
              </div>

              {voiceBanner && (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    padding: '10px 12px',
                    borderRadius: 8,
                    fontSize: 13,
                    background: voiceBanner.type === 'success' ? '#ecfdf5' : '#fef2f2',
                    color: voiceBanner.type === 'success' ? '#065f46' : '#991b1b',
                    border: `1px solid ${voiceBanner.type === 'success' ? '#a7f3d0' : '#fecaca'}`,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {voiceBanner.type === 'success' ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
                    <span>{voiceBanner.text}</span>
                  </div>
                  {voiceBanner.availableSpeakers && voiceBanner.availableSpeakers.length > 0 && (
                    <div style={{ fontSize: 12, color: '#7f1d1d', wordBreak: 'break-word' }}>
                      <strong>Provider speakers:</strong> {voiceBanner.availableSpeakers.slice(0, 20).join(', ')}
                      {voiceBanner.availableSpeakers.length > 20
                        ? ` (+${voiceBanner.availableSpeakers.length - 20} more)`
                        : ''}
                    </div>
                  )}
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <label style={{ fontSize: 13, fontWeight: 600 }}>
                  Sarvam TTS Model
                  <select
                    aria-label="Sarvam TTS Model"
                    value={activeModel}
                    onChange={(e) => handleModelChange(e.target.value as SarvamTtsModel)}
                    style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1' }}
                  >
                    {SARVAM_MODELS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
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

              {activeModel === 'bulbul:v3' ? (
                <label style={{ fontSize: 13, fontWeight: 600 }}>
                  Sarvam V3 Speaker (Verified Catalog)
                  <select
                    aria-label="Sarvam V3 Speaker"
                    value={activeSpeaker}
                    onChange={(e) => {
                      setVoiceBanner(null);
                      setExtra({ sarvamSpeaker: e.target.value });
                    }}
                    style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1' }}
                  >
                    {SARVAM_V3_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <div style={{ display: 'grid', gap: 10 }}>
                  <label style={{ fontSize: 13, fontWeight: 600 }}>
                    Sarvam V4 Flash Persona (Verified Only)
                    <select
                      aria-label="Sarvam V4 Flash Persona"
                      value={isCustomV4Selected ? '__custom__' : activeSpeaker}
                      onChange={(e) => {
                        const val = e.target.value;
                        setVoiceBanner(null);
                        if (val === '__custom__') {
                          setCustomV4Mode(true);
                          if (v4PresetSet.has(activeSpeaker)) {
                            setExtra({ sarvamSpeaker: '' });
                          }
                        } else {
                          setCustomV4Mode(false);
                          setExtra({ sarvamSpeaker: val });
                          const preset = SARVAM_V4_VERIFIED_PRESETS.find((p) => p.id === val);
                          if (preset) setTestLang(preset.lang);
                        }
                      }}
                      style={{ width: '100%', padding: 8, marginTop: 4, borderRadius: 6, border: '1px solid #cbd5e1' }}
                    >
                      {SARVAM_V4_VERIFIED_PRESETS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                      <option value="__custom__">Custom V4 Persona ID (Backend Validated)...</option>
                    </select>
                  </label>

                  {isCustomV4Selected && (
                    <label style={{ fontSize: 13, fontWeight: 600 }}>
                      Custom V4 Persona ID (&lt;name&gt;_&lt;language&gt;_&lt;style&gt;)
                      <input
                        type="text"
                        aria-label="Custom V4 Persona ID"
                        placeholder="e.g. kavya_hi_conversational"
                        value={String(extra.sarvamSpeaker ?? '')}
                        onChange={(e) => {
                          setVoiceBanner(null);
                          setExtra({ sarvamSpeaker: e.target.value.trim().toLowerCase() });
                        }}
                        style={{
                          width: '100%',
                          padding: 8,
                          marginTop: 4,
                          borderRadius: 6,
                          border: `1px solid ${
                            !activeSpeaker || V4_PERSONA_FORMAT_RE.test(activeSpeaker) ? '#cbd5e1' : '#f87171'
                          }`,
                          boxSizing: 'border-box',
                        }}
                      />
                    </label>
                  )}

                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: 8,
                      background: '#fffbeb',
                      border: '1px solid #fde68a',
                      fontSize: 12,
                      color: '#78350f',
                      lineHeight: 1.5,
                      display: 'grid',
                      gap: 4,
                    }}
                  >
                    <div>
                      <strong>Compatibility:</strong> {getLanguageCompatText(activeSpeaker)}
                    </div>
                    <div>
                      <strong>Gujarati Status:</strong> {GUJARATI_V4_UNVERIFIED_NOTICE}
                    </div>
                    <div>
                      Bulbul V4 Flash is <strong>Experimental</strong> and accepts only verified V4 persona IDs (legacy
                      V3 names such as <code>priya</code> are rejected). Preview with <strong>Test Voice</strong> before
                      saving.
                    </div>
                    {!hasVerifiedGujaratiV4 && (
                      <div>
                        <button
                          type="button"
                          onClick={() => {
                            handleModelChange('bulbul:v3');
                            setTestLang('gu');
                          }}
                          style={{
                            marginTop: 4,
                            padding: '5px 10px',
                            borderRadius: 6,
                            border: '1px solid #d97706',
                            background: '#fff',
                            color: '#92400e',
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          Switch to Bulbul V3 + Priya for Gujarati
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginTop: 4 }}>
                <select
                  aria-label="Preview Language"
                  value={testLang}
                  onChange={(e) => setTestLang(e.target.value as 'gu' | 'hi' | 'en')}
                  style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
                >
                  <option value="en">Preview: English (en-IN)</option>
                  <option value="gu">
                    {activeModel === 'bulbul:v4-flash' && !hasVerifiedGujaratiV4
                      ? 'Preview: Gujarati (gu-IN — Unverified on V4; use V3 + Priya)'
                      : 'Preview: Gujarati (gu-IN)'}
                  </option>
                  <option value="hi">Preview: Hindi (hi-IN)</option>
                </select>
                <button
                  type="button"
                  onClick={() => void handleTestSarvam('')}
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
                    cursor: voiceLoading ? 'not-allowed' : 'pointer',
                  }}
                >
                  <Volume2 size={14} />
                  {voiceLoading ? 'Generating Preview...' : 'Test Voice'}
                </button>
              </div>
              {activeModel === 'bulbul:v4-flash' && activeV4Preset && (
                <div style={{ fontSize: 12, color: '#64748b' }}>
                  Recommended preview language for <strong>{activeV4Preset.id}</strong>: {activeV4Preset.compatLabel}
                </div>
              )}

              {sttStatus && (
                <div
                  style={{
                    marginTop: 6,
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: sttStatus.limitReached ? '#fef2f2' : '#f8fafc',
                    border: `1px solid ${sttStatus.limitReached ? '#fecaca' : '#e2e8f0'}`,
                    fontSize: 12,
                    color: sttStatus.limitReached ? '#991b1b' : '#334155',
                    display: 'grid',
                    gap: 4,
                  }}
                >
                  <div>
                    <strong>Speech-to-Text (STT) Engine:</strong>{' '}
                    {sttStatus.activeForCalls
                      ? `Sarvam Saaras (${sttStatus.model}) — Active`
                      : sttStatus.sttProvider === 'sarvam_saaras'
                        ? `Sarvam Saaras (${sttStatus.model}) — Blocked (${sttStatus.blockedReason || 'unavailable'})`
                        : 'Twilio Gather (Legacy Default)'}
                  </div>
                  <div>
                    <strong>Estimated Audio Usage:</strong> {sttStatus.estimatedAudioMinutesUsed.toFixed(2)} /{' '}
                    {sttStatus.maxAudioMinutes} min{sttStatus.limitReached ? ' — LIMIT REACHED' : ''}
                    {sttStatus.lastErrorMessage ? ` (${sttStatus.lastErrorMessage})` : ''}
                  </div>
                  <div style={{ fontSize: 11, color: '#64748b' }}>
                    {sttStatus.usageDisclaimer ||
                      'Application-side estimate only; does not query or guarantee remaining Sarvam trial credits.'}
                  </div>
                </div>
              )}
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
                  aria-label="Playground Model"
                  value={activeModel}
                  onChange={(e) => handleModelChange(e.target.value as SarvamTtsModel)}
                  style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
                >
                  {SARVAM_MODELS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.id}
                    </option>
                  ))}
                </select>
                {activeModel === 'bulbul:v3' ? (
                  <select
                    aria-label="Playground V3 Speaker"
                    value={activeSpeaker}
                    onChange={(e) => setExtra({ sarvamSpeaker: e.target.value })}
                    style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
                  >
                    {SARVAM_V3_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <select
                    aria-label="Playground V4 Persona"
                    value={v4PresetSet.has(activeSpeaker) ? activeSpeaker : '__custom__'}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val !== '__custom__') {
                        setExtra({ sarvamSpeaker: val });
                        const preset = SARVAM_V4_VERIFIED_PRESETS.find((p) => p.id === val);
                        if (preset) setTestLang(preset.lang);
                      }
                    }}
                    style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
                  >
                    {SARVAM_V4_VERIFIED_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                    {!v4PresetSet.has(activeSpeaker) && (
                      <option value="__custom__">Custom: {activeSpeaker || '(none)'}</option>
                    )}
                  </select>
                )}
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
