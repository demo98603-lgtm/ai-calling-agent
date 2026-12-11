import { Injectable, Optional } from '@nestjs/common';
import { TravelPackagesService } from '../../crm/services/travel-packages.service';
import { GeminiService } from '../../ai/services/gemini.service';
import { AiSettingsService } from '../../ai/services/ai-settings.service';
import { TravelPackage } from '../../crm/entities/travel-package.entity';
import { ConversationStage, SupportedVoiceLanguage, VoiceCall } from '../entities/voice-call.entity';
import { VoiceCallTranscript } from '../entities/voice-call-transcript.entity';
import { CrmContact } from '../../crm/entities/crm-contact.entity';

export interface VoiceTurnInput {
  call: VoiceCall;
  utterance: string;
  history: VoiceCallTranscript[];
  contact?: CrmContact | null;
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
    if (/\b(kem cho|maja ma|ketla|tamare|amare|bhai|chhe|su|kyare)\b/.test(lower)) return 'gu-en';
    if (/\b(namaste|kaise|kitna|kitne|kahan|chahiye|batao|haan|nahi|theek)\b/.test(lower)) return 'hi-en';
    return fallback === 'gu' || fallback === 'hi' || fallback === 'ar' ? fallback : 'en';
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
    const { call, utterance, history, contact } = input;
    const detectedLanguage = this.detectLanguage(utterance, call.language);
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
}
