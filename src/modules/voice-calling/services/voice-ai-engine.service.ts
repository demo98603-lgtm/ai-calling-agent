import { Injectable, Optional } from '@nestjs/common';
import { TravelPackagesService } from '../../crm/services/travel-packages.service';
import { GeminiService } from '../../ai/services/gemini.service';
import { AiSettingsService } from '../../ai/services/ai-settings.service';
import { TravelPackage } from '../../crm/entities/travel-package.entity';
import { ConversationStage, SupportedVoiceLanguage, VoiceCall } from '../entities/voice-call.entity';
import { VoiceCallTranscript } from '../entities/voice-call-transcript.entity';
import { VoiceAgentSettings } from '../entities/voice-agent-settings.entity';
import { CrmContact } from '../../crm/entities/crm-contact.entity';

export interface VoiceTurnInput {
  call: VoiceCall;
  utterance: string;
  history: VoiceCallTranscript[];
  contact?: CrmContact | null;
  settings?: VoiceAgentSettings | null;
}

export interface VoiceTurnOutput {
  replyText: string;
  detectedLanguage: SupportedVoiceLanguage;
  nextStage: ConversationStage;
  extractedRequirements: Record<string, unknown>;
  recommendedPackages: TravelPackage[];
  selectedPackageId?: string | null;
  shouldTransferToHuman: boolean;
  transferReason?: string;
  offerWhatsAppShare: boolean;
  outcome?: string;
  geminiMs?: number;
  usedFallbackReply?: boolean;
}

@Injectable()
export class VoiceAiEngineService {
  constructor(
    private readonly packagesService: TravelPackagesService,
    @Optional() private readonly geminiService?: GeminiService,
    @Optional() private readonly aiSettingsService?: AiSettingsService,
  ) {}

  detectLanguage(text: string, fallback: SupportedVoiceLanguage = 'en'): SupportedVoiceLanguage {
    const t = text.trim();
    if (!t) return fallback;
    // Arabic script
    if (/[\u0600-\u06FF]/.test(t)) return 'ar';
    // Gujarati script
    if (/[\u0A80-\u0AFF]/.test(t)) {
      return /[a-zA-Z]{3,}/.test(t) ? 'gu-en' : 'gu';
    }
    // Devanagari (Hindi) script
    if (/[\u0900-\u097F]/.test(t)) {
      return /[a-zA-Z]{3,}/.test(t) ? 'hi-en' : 'hi';
    }
    // Romanized Gujarati / Hindi cues
    const lower = t.toLowerCase();
    if (/\b(kem cho|maja ma|ketla|tamare|amare|bhai|chhe|su|kyare|samay|nathi|karvi|karvu|mokli|tamara|hu)\b/.test(lower)) return 'gu-en';
    if (/\b(namaste|kaise|kitna|kitne|kahan|chahiye|batao|haan|nahi|theek|samajh|baad|kal|kare)\b/.test(lower)) return 'hi-en';
    return fallback === 'gu' || fallback === 'hi' || fallback === 'ar' || fallback === 'gu-en' || fallback === 'hi-en'
      ? fallback
      : 'en';
  }

  isJarvisBdeMode(settings?: VoiceAgentSettings | null, utterance = '', existingReqs: Record<string, unknown> = {}): boolean {
    const extra = (settings?.extraConfig || {}) as Record<string, unknown>;
    if (extra.personaMode === 'travel') return false;
    if (extra.personaMode === 'jarvis_bde') return true;
    if (/priya|jarvis/i.test(settings?.agentName || '') || /jarvis/i.test(settings?.businessInfo || '')) {
      return true;
    }
    if (existingReqs.personaMode === 'jarvis_bde' || existingReqs.technologyRequirement || existingReqs.requestedFounderDiscussion) {
      return true;
    }
    return /\b(jarvis|founder|director|automation|ai development|ai agent|software|modernization|web app|mobile app|product engineering|cloud solution)\b/i.test(
      utterance,
    );
  }

  extractBdeRequirements(
    text: string,
    existing: Record<string, unknown> = {},
  ): Record<string, unknown> {
    const updated: Record<string, unknown> = { ...existing, personaMode: 'jarvis_bde' };
    const lower = text.toLowerCase();

    if (/\b(ai agent|ai agents|ai development|artificial intelligence|genai|machine learning)\b/i.test(lower)) {
      updated.technologyRequirement = 'AI & Automation';
    } else if (/\b(automation|workflow|automate)\b/i.test(lower)) {
      updated.technologyRequirement = 'AI & Automation';
    } else if (/\b(mobile app|android|ios|flutter)\b/i.test(lower)) {
      updated.technologyRequirement = 'Mobile Application';
    } else if (/\b(web|website|portal|saas|platform)\b/i.test(lower)) {
      updated.technologyRequirement = 'Web Application';
    } else if (/\b(cloud|aws|azure|gcp|devops)\b/i.test(lower)) {
      updated.technologyRequirement = 'Cloud Solutions';
    } else if (/\b(moderniz|legacy|upgrade)\b/i.test(lower)) {
      updated.technologyRequirement = 'Technology Modernization';
    } else if (/\b(software|crm|erp|custom|product engineering|application)\b/i.test(lower)) {
      updated.technologyRequirement = 'Custom Software';
    }

    if (/\b(new|scratch|build new|nava|navu|naya|develop)\b/i.test(lower)) {
      updated.engagementType = 'new_build';
    } else if (/\b(existing|improve|upgrade|modernize|fix|sudhar|purani)\b/i.test(lower)) {
      updated.engagementType = 'improve_existing';
    }

    if (/\b(founder|director|owner|ceo|md|sir)\b/i.test(lower)) {
      updated.requestedFounderDiscussion = true;
      updated.outcome = 'Founder / Director discussion requested';
    }

    if (/\b(busy|no time|not a good time|call later|in a meeting|meeting ma|time nathi|baad mein|pachhi)\b/i.test(lower)) {
      updated.busy = true;
      if (!updated.outcome) updated.outcome = 'Busy – follow-up needed';
    }

    if (/\b(tomorrow|kal|kale|\d{1,2}\s*(?:am|pm)|morning|afternoon|evening)\b/i.test(lower) && (updated.busy || /callback|call back|call me/i.test(lower))) {
      updated.callbackPreference = text.trim().slice(0, 120);
      updated.outcome = 'Callback requested';
    }

    if (/\b(whatsapp|message|msg|ping)\b/i.test(lower)) {
      updated.preferredChannel = 'whatsapp';
      updated.outcome = 'WhatsApp follow-up requested';
    }

    if (/\b(not interested|no thanks|don't call|stop calling|no requirement|nothing right now|zaroorat nahi|nathi)\b/i.test(lower) && !updated.busy) {
      updated.outcome = /\b(no requirement|nothing right now|zaroorat nahi)\b/i.test(lower)
        ? 'No requirement currently'
        : 'Not interested';
    }

    if (updated.technologyRequirement && !updated.requestedFounderDiscussion && !updated.busy) {
      updated.outcome = 'Interested – requirement identified';
      if (!updated.projectContext) updated.projectContext = text.trim().slice(0, 240);
    }

    if (existing.requestedFounderDiscussion && !existing.founderTopic && text.trim().length > 3 && !/\b(founder|director)\b/i.test(lower)) {
      updated.founderTopic = text.trim().slice(0, 200);
    }

    return updated;
  }

  detectHandoverTrigger(text: string): { trigger: boolean; reason?: string } {
    const lower = text.toLowerCase();
    if (
      /\b(human|agent|representative|manager|executive|person|talk to someone|transfer|insaan|vyakti)\b/.test(lower)
    ) {
      return { trigger: true, reason: 'Customer requested a human travel executive' };
    }
    if (/\b(discount|special price|negotiate|custom quote|corporate|visa issue|complaint|angry|bad)\b/.test(lower)) {
      return { trigger: true, reason: 'Special pricing approval or complex/escalated request' };
    }
    return { trigger: false };
  }

  extractRequirementsFromText(
    text: string,
    existing: Record<string, unknown> = {},
  ): Record<string, unknown> {
    const updated = { ...existing };
    const lower = text.toLowerCase();

    const destMatch = lower.match(
      /\b(dubai|singapore|kashmir|europe|bali|thailand|maldives|goa|kerala|manali|shimla|switzerland|paris|london|abu dhabi)\b/i,
    );
    if (destMatch) {
      updated.destination = destMatch[1].charAt(0).toUpperCase() + destMatch[1].slice(1).toLowerCase();
    }

    const budgetMatch = lower.match(/(?:under|budget|around|rs\.?|inr|₹)\s*(\d[\d,]*)\s*(k|lakh|lakhs)?/i);
    if (budgetMatch) {
      let amount = Number(budgetMatch[1].replace(/,/g, ''));
      const unit = (budgetMatch[2] || '').toLowerCase();
      if (unit === 'k') amount *= 1000;
      if (unit.startsWith('lakh')) amount *= 100000;
      if (Number.isFinite(amount) && amount > 0) updated.budget = amount;
    }

    const peopleMatch = lower.match(/(\d+)\s*(?:people|persons|adults|members|pax|log)/i);
    if (peopleMatch) updated.adults = Number(peopleMatch[1]);

    const daysMatch = lower.match(/(\d+)\s*(?:days|day|nights|night|din)/i);
    if (daysMatch) updated.days = Number(daysMatch[1]);

    if (/\b(honeymoon|couple)\b/i.test(lower)) updated.tripType = 'Honeymoon Packages';
    else if (/\b(family)\b/i.test(lower)) updated.tripType = 'Family Packages';
    else if (/\b(group)\b/i.test(lower)) updated.tripType = 'Group Tours';

    return updated;
  }

  async searchMatchingPackages(reqs: Record<string, unknown>): Promise<TravelPackage[]> {
    const destination = typeof reqs.destination === 'string' ? reqs.destination : undefined;
    const category = typeof reqs.tripType === 'string' ? reqs.tripType : undefined;
    const maxBudget = typeof reqs.budget === 'number' ? reqs.budget : undefined;

    const { items } = await this.packagesService.list({
      activeOnly: true,
      destination,
      category,
      maxBudget,
      take: 5,
    });

    if (items.length > 0) return items;

    // Fallback: broaden search without budget/category if no exact match
    if (destination) {
      const broader = await this.packagesService.list({ activeOnly: true, search: destination, take: 5 });
      if (broader.items.length > 0) return broader.items;
    }

    const featured = await this.packagesService.list({ activeOnly: true, take: 3 });
    return featured.items;
  }

  async processTurn(input: VoiceTurnInput): Promise<VoiceTurnOutput> {
    const { call, utterance, history, contact, settings } = input;
    const detectedLanguage = this.detectLanguage(utterance, call.language);

    if (this.isJarvisBdeMode(settings, utterance, call.extractedRequirements || {})) {
      return this.processBdeTurn({ ...input, settings }, detectedLanguage);
    }

    const handover = this.detectHandoverTrigger(utterance);

    const mergedReqs = this.extractRequirementsFromText(utterance, {
      ...(call.extractedRequirements || {}),
      ...(contact?.destination ? { destination: contact.destination } : {}),
      ...(contact?.budget ? { budget: contact.budget } : {}),
      ...(contact?.adults ? { adults: contact.adults } : {}),
    });

    const packages = await this.searchMatchingPackages(mergedReqs);

    if (handover.trigger) {
      return {
        replyText:
          'Certainly, I am transferring you to our senior travel executive right away and sharing your details so you do not have to repeat anything.',
        detectedLanguage,
        nextStage: 'handover',
        extractedRequirements: mergedReqs,
        recommendedPackages: packages,
        selectedPackageId: call.selectedPackageId,
        shouldTransferToHuman: true,
        transferReason: handover.reason,
        offerWhatsAppShare: false,
      };
    }

    const nextStage = this.determineNextStage(call.conversationStage, mergedReqs, packages);
    const offerWhatsAppShare = /\b(whatsapp|send|share|details|itinerary|quote|quotation)\b/i.test(utterance);

    // Try Gemini if configured
    const apiKey = await this.resolveGeminiApiKey();
    if (apiKey && this.geminiService) {
      try {
        const systemPrompt = this.buildSystemPrompt(detectedLanguage, nextStage, mergedReqs, packages, contact);
        const geminiRes = await this.geminiService.generateResponse({
          apiKey,
          systemPrompt,
          history: history.slice(-10).map((h) => ({
            role: h.speaker === 'customer' ? 'user' : 'model',
            text: h.text,
          })),
          message: utterance,
          temperature: 0.5,
          maxTokens: 220,
          timeoutMs: 6000,
        });
        if (geminiRes.text?.trim()) {
          return {
            replyText: geminiRes.text.trim(),
            detectedLanguage,
            nextStage,
            extractedRequirements: mergedReqs,
            recommendedPackages: packages,
            selectedPackageId: packages[0]?.id || call.selectedPackageId,
            shouldTransferToHuman: false,
            offerWhatsAppShare,
          };
        }
      } catch {
        // Fall through to deterministic grounded response
      }
    }

    const replyText = this.buildDeterministicReply(detectedLanguage, mergedReqs, packages, offerWhatsAppShare);
    return {
      replyText,
      detectedLanguage,
      nextStage,
      extractedRequirements: mergedReqs,
      recommendedPackages: packages,
      selectedPackageId: packages[0]?.id || call.selectedPackageId,
      shouldTransferToHuman: false,
      offerWhatsAppShare,
    };
  }

  async generateCallSummary(call: VoiceCall, transcripts: VoiceCallTranscript[]): Promise<string> {
    if (transcripts.length === 0) {
      return `Call ${call.direction} (${call.status}) with ${call.customerName || call.phoneNumber}. Duration: ${call.durationSeconds}s.`;
    }

    const apiKey = await this.resolveGeminiApiKey();
    if (apiKey && this.geminiService) {
      try {
        const convo = transcripts.map((t) => `${t.speaker.toUpperCase()}: ${t.text}`).join('\n');
        const res = await this.geminiService.generateResponse({
          apiKey,
          systemPrompt:
            'Summarize this travel sales call in 3-4 concise bullet points: customer intent, travel requirements, packages discussed, and next action.',
          message: convo,
          temperature: 0.3,
          maxTokens: 200,
          timeoutMs: 6000,
        });
        if (res.text?.trim()) return res.text.trim();
      } catch {
        // Fallback below
      }
    }

    const reqs = JSON.stringify(call.extractedRequirements || {});
    return `Call (${call.direction}, ${call.status}, ${call.durationSeconds}s) with ${call.customerName || call.phoneNumber}. Language: ${call.language}. Requirements: ${reqs}.`;
  }

  private async resolveGeminiApiKey(): Promise<string> {
    if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY;
    try {
      const svc = this.aiSettingsService as unknown as { getSettings?: () => Promise<{ geminiApiKey?: string }> } | undefined;
      const settings = await svc?.getSettings?.();
      return settings?.geminiApiKey || '';
    } catch {
      return '';
    }
  }

  private determineNextStage(
    current: ConversationStage,
    reqs: Record<string, unknown>,
    packages: TravelPackage[],
  ): ConversationStage {
    if (!reqs.destination) return 'requirements';
    if (!reqs.budget) return 'budget';
    if (packages.length > 0 && (current === 'greeting' || current === 'requirements' || current === 'budget')) {
      return 'package_explain';
    }
    return current === 'greeting' ? 'purpose' : current;
  }

  private buildSystemPrompt(
    lang: SupportedVoiceLanguage,
    stage: ConversationStage,
    reqs: Record<string, unknown>,
    packages: TravelPackage[],
    contact?: CrmContact | null,
  ): string {
    const pkgContext = packages
      .map(
        (p) =>
          `- ${p.name} (${p.packageCode}): ${p.destination}, ${p.duration}, Price: ${p.currency} ${p.pricePerPerson}/person (Starting ${p.startingPrice}), Hotel: ${p.hotelCategory || 'Standard'}`,
      )
      .join('\n');

    return [
      'You are Aarav, a warm, experienced travel consultant at Jainam Tours & Travellers.',
      'If asked whether you are AI, answer honestly. Never impersonate a human.',
      `Speak naturally in ${lang} (1-2 short conversational sentences, max 25 words total).`,
      'NEVER repeat greetings if conversation history already exists.',
      'NEVER ask for information already present in Collected requirements below.',
      'First briefly acknowledge what the customer just said, then ask only ONE natural follow-up question or answer their question.',
      'If the customer changes destination/budget, adapt smoothly.',
      `Current stage: ${stage}.`,
      `Known CRM customer: ${contact ? `${contact.name} (${contact.leadStatus})` : 'New caller'}.`,
      `Collected requirements: ${JSON.stringify(reqs)}.`,
      'ONLY quote verified packages from this list (never invent prices or hotels):',
      pkgContext || 'No exact package match yet; ask clarifying details or offer a human specialist.',
    ].join('\n');
  }

  private buildDeterministicReply(
    lang: SupportedVoiceLanguage,
    reqs: Record<string, unknown>,
    packages: TravelPackage[],
    offerWhatsApp: boolean,
  ): string {
    const isGu = lang === 'gu' || lang === 'gu-en';
    const isHi = lang === 'hi' || lang === 'hi-en';

    if (!reqs.destination) {
      if (isGu) return 'Namaste! Jainam Tours & Travellers ma tamaru swagat chhe. Tamne kya destination par jawanu plan chhe?';
      if (isHi) return 'Namaste! Jainam Tours & Travellers mein aapka swagat hai. Aap kis destination par jaana chahte hain?';
      return 'Thank you for calling Jainam Tours & Travellers. Which destination are you planning to visit?';
    }

    if (!reqs.days) {
      if (isGu) return `Bahuj saras, ${reqs.destination}! Tamne ketla divas ni trip plan karvi chhe?`;
      if (isHi) return `Bahut badhiya, ${reqs.destination}! Aap kitne din ki trip plan kar rahe hain?`;
      return `Great choice, ${reqs.destination}! How many days are you planning for your trip?`;
    }

    if (!reqs.adults) {
      if (isGu) return 'Tamari sathe ketla loko (adults ane children) travel karwana chhe?';
      if (isHi) return 'Aapke saath kitne log travel karne wale hain?';
      return 'How many travellers will be joining the trip?';
    }

    if (!reqs.budget) {
      if (isGu) return 'Tamaru per person budget ketlu rakhwu chhe?';
      if (isHi) return 'Aapka per person budget lagbhag kitna hai?';
      return 'What is your approximate budget per person?';
    }

    if (offerWhatsApp && packages.length > 0) {
      const p = packages[0];
      if (isGu) return `Perfect! Hu ${p.name} package ni full details tamara WhatsApp par mokli rahyo chhu ane tamari booking inquiry confirm kari chhe.`;
      if (isHi) return `Perfect! Main ${p.name} package ki poori details aapke WhatsApp par bhej raha hoon aur aapki booking inquiry confirm kar di hai.`;
      return `Perfect! I am sending the full details of ${p.name} to your WhatsApp right now and have noted your booking inquiry.`;
    }

    if (packages.length > 0) {
      const p = packages[0];
      const highlights = Array.isArray(p.itinerary) && p.itinerary.length > 0
        ? p.itinerary.slice(0, 2).map((d: { title?: string }) => d.title).filter(Boolean).join(', ')
        : p.description?.slice(0, 90) || '';
      return `For ${p.destination}, we have our popular ${p.name} package for ${p.duration}, starting at ${p.currency} ${p.pricePerPerson} per person. It includes ${p.hotelCategory || 'comfortable'} hotel stay${p.meals ? ` with ${p.meals}` : ''}${highlights ? `, covering ${highlights}` : ''}. Would you like me to confirm this package and share the full itinerary on your WhatsApp?`;
    }

    return `I have noted your requirements for ${reqs.destination}. Let me connect you with our travel specialist for a custom quote.`;
  }

  private async processBdeTurn(
    input: VoiceTurnInput,
    detectedLanguage: SupportedVoiceLanguage,
  ): Promise<VoiceTurnOutput> {
    const { call, utterance, history, contact, settings } = input;
    const mergedReqs = this.extractBdeRequirements(utterance, call.extractedRequirements || {});
    const extra = (settings?.extraConfig || {}) as Record<string, unknown>;
    const customPrompt = typeof extra.systemPrompt === 'string' && extra.systemPrompt.trim() ? extra.systemPrompt.trim() : null;

    let nextStage: ConversationStage = call.conversationStage || 'greeting';
    if (mergedReqs.outcome === 'Not interested' || mergedReqs.outcome === 'No requirement currently') {
      nextStage = 'completed';
    } else if (mergedReqs.busy || mergedReqs.callbackPreference || mergedReqs.preferredChannel === 'whatsapp') {
      nextStage = 'follow_up';
    } else if (mergedReqs.requestedFounderDiscussion) {
      nextStage = 'handover';
    } else if (mergedReqs.technologyRequirement && !mergedReqs.engagementType) {
      nextStage = 'details';
    } else if (mergedReqs.technologyRequirement) {
      nextStage = 'crm_sync';
    } else {
      nextStage = 'requirements';
    }

    const offerWhatsAppShare = mergedReqs.preferredChannel === 'whatsapp';
    const apiKey = await this.resolveGeminiApiKey();

    if (apiKey && this.geminiService) {
      const geminiStart = Date.now();
      try {
        const systemPrompt = this.buildBdeSystemPrompt(
          detectedLanguage,
          nextStage,
          mergedReqs,
          history,
          contact,
          customPrompt,
        );
        const geminiRes = await this.geminiService.generateResponse({
          apiKey,
          systemPrompt,
          history: history.slice(-8).map((h) => ({
            role: h.speaker === 'customer' ? 'user' : 'model',
            text: h.text,
          })),
          message: utterance,
          temperature: 0.4,
          maxTokens: 120,
          timeoutMs: 3500,
        });
        const geminiMs = Date.now() - geminiStart;
        if (geminiRes.text?.trim()) {
          return {
            replyText: geminiRes.text.trim(),
            detectedLanguage,
            nextStage,
            extractedRequirements: mergedReqs,
            recommendedPackages: [],
            selectedPackageId: null,
            shouldTransferToHuman: false,
            offerWhatsAppShare,
            outcome: typeof mergedReqs.outcome === 'string' ? mergedReqs.outcome : undefined,
            geminiMs,
            usedFallbackReply: false,
          };
        }
      } catch {
        // Fall through to grounded deterministic BDE reply
      }
    }

    const replyText = this.buildBdeDeterministicReply(detectedLanguage, utterance, mergedReqs, history);
    return {
      replyText,
      detectedLanguage,
      nextStage,
      extractedRequirements: mergedReqs,
      recommendedPackages: [],
      selectedPackageId: null,
      shouldTransferToHuman: false,
      offerWhatsAppShare,
      outcome: typeof mergedReqs.outcome === 'string' ? mergedReqs.outcome : undefined,
      geminiMs: 0,
      usedFallbackReply: true,
    };
  }

  private buildBdeSystemPrompt(
    lang: SupportedVoiceLanguage,
    stage: ConversationStage,
    reqs: Record<string, unknown>,
    history: VoiceCallTranscript[],
    contact?: CrmContact | null,
    customOverride?: string | null,
  ): string {
    if (customOverride) {
      return `${customOverride}\nLanguage: ${lang}. Stage: ${stage}. Collected requirements: ${JSON.stringify(reqs)}. Never repeat greetings.`;
    }
    const introAlreadySpoken = history.some((h) => h.speaker === 'ai' && /nine years|9\+ years|digital transformation|ai and automation/i.test(h.text));
    return [
      'You are Priya, a polite, confident, conversational female AI Business Development Executive calling on behalf of Jarvis Technolabs.',
      'Jarvis Technolabs is a digital transformation and technology company with more than 9 years of experience in AI and automation, custom software, web and mobile applications, product engineering, cloud solutions, and technology modernization.',
      'STRICT CONVERSATION RULES:',
      '1. Speak naturally like a real female human executive in 1-2 short conversational sentences (max 30 words). Never sound robotic or scripted.',
      '2. Vary your brief acknowledgements ("I understand", "Sure", "Got it", "Absolutely", "બરાબર", "જી") — never repeat the same opener or echo the customer sentence.',
      introAlreadySpoken
        ? '3. The company introduction has ALREADY been spoken. Do NOT repeat the greeting or company introduction.'
        : '3. If the customer just agreed it is a good time to talk, say "Great, thank you.", briefly introduce Jarvis Technolabs (9+ years, AI, automation, custom software, web/mobile, cloud), and ask if they are planning any software, AI, automation, or modernization initiatives.',
      '4. Respond directly to the customer latest statement even if they change the topic. NEVER force a fixed script.',
      '5. NEVER ask for information already listed in Collected requirements below; ask ONLY ONE question at a time.',
      `6. Language: Respond in ${lang}. If Gujarati or Hindi (or mixed gu-en / hi-en), use natural everyday wording and keep technical terms (AI, Automation, Software, CRM, Cloud) in English naturally.`,
      '7. If the customer wants to speak with the founder/director: say "Absolutely, I understand. I am calling from Jarvis Technolabs to understand your requirements so I can help arrange a more relevant discussion with our founder and consulting team." Then politely ask what topic they would like to discuss. Never pretend to be the founder or confirm an unbooked meeting.',
      '8. If the customer says they are busy: say "No problem at all. I understand you are busy." Then ask if tomorrow works for a callback and what time, or offer WhatsApp coordination. Never pressure them.',
      '9. Never fabricate prices, timelines, client case studies, or claim a WhatsApp message was sent unless confirmed.',
      '10. Respect requests to end the call immediately and politely.',
      `Current stage: ${stage}. Known CRM contact: ${contact ? contact.name : 'Prospect'}.`,
      `Collected requirements: ${JSON.stringify(reqs)}.`,
    ].join('\n');
  }

  private buildBdeDeterministicReply(
    lang: SupportedVoiceLanguage,
    utterance: string,
    reqs: Record<string, unknown>,
    history: VoiceCallTranscript[],
  ): string {
    const isGu = lang === 'gu' || lang === 'gu-en';
    const isHi = lang === 'hi' || lang === 'hi-en';
    const lower = utterance.toLowerCase();
    const introAlreadySpoken = history.some((h) => h.speaker === 'ai' && /nine years|9\+ years|digital transformation|ai and automation/i.test(h.text));

    // Busy / callback / WhatsApp branch
    if (reqs.preferredChannel === 'whatsapp') {
      if (isGu) return 'ચોક્કસ, તમે અમને WhatsApp કરી શકો છો. તમારો ખૂબ ખૂબ આભાર. તમારો દિવસ શુભ રહે!';
      if (isHi) return 'Bilkul, aap humein WhatsApp par message kar sakte hain. Aapke samay ke liye dhanyavaad!';
      return 'Certainly. Please feel free to message us on WhatsApp. Thank you for your time. Have a wonderful day!';
    }
    if (reqs.callbackPreference) {
      if (isGu) return `બરાબર, અમે તમારો callback note કરી લીધો છે. તમે ઇચ્છો તો WhatsApp પર પણ સમય share કરી શકો છો. આભાર!`;
      if (isHi) return 'Theek hai, maine aapka callback time note kar liya hai. Aapke samay ke liye bahut dhanyavaad!';
      return 'Understood, I have noted your preferred callback timing. Thank you for your time and have a great day!';
    }
    if (reqs.busy && /\b(no|nahi|nathi|don't|dont)\b/i.test(lower) && introAlreadySpoken) {
      if (isGu) return 'બિલકુલ, કોઈ વાંધો નહીં. તમે મને WhatsApp પર પણ તમારો convenient સમય જણાવી શકો છો.';
      if (isHi) return 'Koi baat nahi. Aap apna convenient time WhatsApp par bhi share kar sakte hain.';
      return "That's absolutely fine. You can also share a convenient time with me over WhatsApp, and we can coordinate accordingly.";
    }
    if (reqs.busy) {
      if (isGu) return 'બિલકુલ, કોઈ વાંધો નહીં. તમારા માટે કાલે કયો સમય convenient રહેશે?';
      if (isHi) return 'Koi baat nahi, main samajh sakti hoon aap busy hain. Kya kal baat karne ke liye koi sahi samay rahega?';
      return "No problem at all. I understand you're busy. Would tomorrow be a convenient time for a callback? What time would work best for you?";
    }

    // Founder / Director request branch
    if (reqs.requestedFounderDiscussion && !reqs.founderTopic) {
      if (isGu) return 'બિલકુલ, હું સમજી શકું છું. અમારા founder અને consulting team સાથે યોગ્ય discussion ગોઠવવા માટે, તમે ટૂંકમાં જણાવી શકો કે કયા topic પર વાત કરવી છે?';
      if (isHi) return 'Bilkul, main samajh sakti hoon. Hamare founder aur consulting team ke saath sahi discussion arrange karne ke liye, kya aap bata sakte hain ki aap kis topic par baat karna chahte hain?';
      return "Absolutely, I understand. I'm calling from Jarvis Technolabs to understand your requirements so I can help arrange a more relevant discussion with our founder and consulting team. May I know briefly what topic you'd like to discuss?";
    }

    // Not interested branch
    if (reqs.outcome === 'Not interested' || reqs.outcome === 'No requirement currently') {
      if (isGu) return 'બરાબર, તમારો સમય આપવા બદલ ખૂબ ખૂબ આભાર. ભવિષ્યમાં કોઈ requirement હોય તો ચોક્કસ જણાવજો.';
      if (isHi) return 'Theek hai, aapka samay dene ke liye bahut dhanyavaad. Aage kabhi requirement ho toh zaroor batayega.';
      return 'Understood, thank you very much for your time today. Feel free to reach out if you ever need any technology support in the future.';
    }

    // Permission / Company Intro
    if (!introAlreadySpoken && !reqs.technologyRequirement && /\b(yes|yeah|sure|ok|okay|haan|ha|bolo|bol|ji)\b/i.test(lower)) {
      if (isGu) return 'ખૂબ ખૂબ આભાર. Jarvis Technolabs છેલ્લા 9 વર્ષથી AI, Automation, Custom Software અને Web-Mobile Apps માં કામ કરે છે. શું તમે અત્યારે કોઈ નવું software કે AI initiative plan કરી રહ્યા છો?';
      if (isHi) return 'Dhanyavaad. Jarvis Technolabs pichhle 9 saalon se AI, Automation, Custom Software aur Web-Mobile applications mein kaam kar rahi hai. Kya aap abhi koi naya software ya AI initiative plan kar rahe hain?';
      return "Great, thank you. Jarvis Technolabs is a digital transformation and technology company with more than nine years of experience in AI, automation, custom software, web and mobile apps, and cloud solutions. Are you currently planning any new technology initiatives?";
    }

    // Requirement Discovery -> New vs Improve Existing
    if (reqs.technologyRequirement && !reqs.engagementType) {
      if (isGu) return `અચ્છા, હું સમજી શકું છું. તમે અત્યારે ${reqs.technologyRequirement} માટે કંઈ નવું build કરવાનું વિચારી રહ્યા છો કે existing system improve કરવી છે?`;
      if (isHi) return `Bahut achha. Kya aap ${reqs.technologyRequirement} mein kuch naya build karne ki soch rahe hain ya existing system improve karna chahte hain?`;
      return `That's a great area. We work on ${reqs.technologyRequirement}. Are you planning to build something new, or are you looking to improve an existing system?`;
    }

    if (reqs.technologyRequirement && reqs.engagementType) {
      if (isGu) return 'બરાબર. હું આ details અમારી consulting team સાથે share કરીશ. તમારા માટે કાલે discussion માટે કયો સમય convenient રહેશે કે હું WhatsApp પર details મોકલું?';
      if (isHi) return 'Bilkul samajh gayi. Main yeh details hamari consulting team ke saath share karungi. Kal discussion ke liye kaunsa samay convenient rahega ya main WhatsApp karun?';
      return 'Got it, thank you for sharing that. Would you prefer to schedule a brief call with our consulting team tomorrow, or should we coordinate on WhatsApp?';
    }

    if (isGu) return 'અચ્છા, હું સમજી શકું છું. શું તમે તમારી business કે technology requirement વિશે થોડું વધુ જણાવી શકો?';
    if (isHi) return 'Ji, main samajh sakti hoon. Kya aap apni business ya technology requirement ke baare mein thoda aur bata sakte hain?';
    return 'I understand. Could you share a little more about what technology or business goals you are currently focusing on?';
  }
}
