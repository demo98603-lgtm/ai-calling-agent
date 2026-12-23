import { Injectable, Optional } from '@nestjs/common';
import { performance } from 'perf_hooks';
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
  confidence?: number | null;
  sttLanguageCode?: string | null;
}

export interface UncertainSpeechEntity {
  field: 'hotel' | 'destination' | 'budget' | 'speech';
  rawPhrase: string;
  possibleInterpretation?: string;
  reason: string;
}

export type VoiceCustomerIntent =
  | 'end_call'
  | 'opt_out_dnd'
  | 'callback_requested'
  | 'follow_up_requested'
  | 'human_handover'
  | 'busy'
  | 'info_request';

export interface VoiceTurnOutput {
  replyText: string;
  rawTranscript?: string;
  normalizedTranscript?: string;
  uncertainEntities?: UncertainSpeechEntity[];
  needsClarification?: boolean;
  detectedLanguage: SupportedVoiceLanguage;
  nextStage: ConversationStage;
  extractedRequirements: Record<string, unknown>;
  recommendedPackages: TravelPackage[];
  selectedPackageId?: string | null;
  shouldTransferToHuman: boolean;
  transferReason?: string;
  shouldHangup?: boolean;
  optOutRequested?: boolean;
  intent?: VoiceCustomerIntent;
  offerWhatsAppShare: boolean;
  outcome?: string;
  geminiFirstTokenMs?: number | null;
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

  detectLanguage(
    text: string,
    fallback: SupportedVoiceLanguage = 'en',
    sttLanguageCode?: string | null,
  ): SupportedVoiceLanguage {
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
    if (
      /\b(kem cho|maja ma|ketla|ketli|tamare|tamne|amare|mane|mari|tamaru|bhai|chhe|su|kyare|kayo|kaya|samay|nathi|karvi|karvu|mokli|tamara|hu|divas|ketlu|rajkot thi|ahmedabad thi|surat thi|javu|jawanu|batavo|aapsho)\b/.test(
        lower,
      )
    ) {
      return 'gu-en';
    }
    if (
      /\b(namaste|kaise|kitna|kitne|kitni|kahan|kaha|chahiye|chahie|batao|bataiye|bata|sakte|dikhao|haan|nahi|theek|samajh|baad|kal|kare|mera|hume|hamara|humko|hamko|mujhe|aap|aapke|paas|kaunsa|kaunse|kaunsi|konsa|konse|kya|hai|hain|mein|tarikh|dinon|liye|ek|teen|saat|paanch|lakh|hajar|hazaar|rupaye|rupya|jana|jaana|se\s+goa|hotel)\b/.test(
        lower,
      )
    ) {
      return 'hi-en';
    }
    const sttHint = String(sttLanguageCode || '').trim().toLowerCase();
    if (sttHint.startsWith('gu')) return 'gu-en';
    if (sttHint.startsWith('hi')) return 'hi-en';
    if (sttHint.startsWith('ar')) return 'ar';
    return fallback === 'gu' || fallback === 'hi' || fallback === 'ar' || fallback === 'gu-en' || fallback === 'hi-en'
      ? fallback
      : 'en';
  }

  private isGeneralPlanOrPackageQuestion(text: string): boolean {
    const lower = text.trim().toLowerCase();
    if (!lower) return false;
    return (
      /\b(kaunsa|kaunse|kaunsi|konsa|konse|kayo|kaya|which|what|kya kya|list|available|show|batao|bataiye|batavo)\b/.test(
        lower,
      ) && /\b(plans?|packages?|tours?|trips?|destinations?|options?|itinerary)\b/.test(lower)
    );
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

  detectCallEndingIntent(
    text: string,
    history: VoiceCallTranscript[] = [],
  ): {
    shouldHangup: boolean;
    optOutRequested: boolean;
    intent?: VoiceCustomerIntent;
    reason?: string;
    outcome?: string;
  } {
    const lower = text.toLowerCase().trim();
    const hasDontStopGuard = /\b(?:don't|do not|please don't|mat)\s+stop\b/i.test(lower) && !/\bstop calling\b/i.test(lower);
    if (hasDontStopGuard) {
      return { shouldHangup: false, optOutRequested: false };
    }

    if (
      /\b(don't call again|do not call again|stop calling|remove my number|dnd|fari call na|call na karsho|mat call karo|call mat karna|unsubscribe)\b/i.test(
        lower,
      )
    ) {
      return {
        shouldHangup: true,
        optOutRequested: true,
        intent: 'opt_out_dnd',
        reason: 'Customer requested DND / no further calls',
        outcome: 'DND / Opt-out requested',
      };
    }
    if (
      /\b(call cut|cut karo|cut the call|call disconnect|disconnect karo|disconnect the call|call bandh karo|hang up|phone rakho|rakho phone|call mukjo|call muki do|baad mein baat|goodbye|bye)\b/i.test(
        lower,
      )
    ) {
      return {
        shouldHangup: true,
        optOutRequested: false,
        intent: 'end_call',
        reason: 'Customer asked to end the call',
        outcome: 'Call ended by customer',
      };
    }
    if (/\b(not interested|no requirement|zaroorat nahi|nathi joiye|kuch nahi chahiye)\b/i.test(lower)) {
      // Do not mistake destination/preference pivots ("not interested in Goa, want Dubai") for call hangup
      const isTopicPivot = /\b(instead|rather|want|need|show me|looking for|prefer|what about|how about)\b/i.test(lower);
      if (!isTopicPivot) {
        return {
          shouldHangup: true,
          optOutRequested: false,
          intent: 'end_call',
          reason: 'Customer indicated not interested',
          outcome: 'Not interested',
        };
      }
    }
    // If previous AI turn made a closing statement (no question mark) or promised specialist callback, short confirmation ends call naturally
    const lastAi = [...history].reverse().find((h) => h.speaker === 'ai');
    if (
      lastAi &&
      !/\?/.test(lastAi.text) &&
      /\b(call karse|call kare|call back|stop|rok|thank you for your time|have a wonderful day|specialist)\b/i.test(lastAi.text) &&
      /^(yes|ok|okay|haan|ha|theek|saras|barabar|done|yes ok and call)[\s.,!]*$/i.test(lower)
    ) {
      return {
        shouldHangup: true,
        optOutRequested: false,
        intent: 'callback_requested',
        reason: 'Customer confirmed closing / callback',
        outcome: 'Callback requested',
      };
    }
    return { shouldHangup: false, optOutRequested: false };
  }

  private classifyIntent(
    reqs: Record<string, unknown>,
    ending: { shouldHangup: boolean; optOutRequested: boolean; intent?: VoiceCustomerIntent },
    handover: { trigger: boolean },
  ): VoiceCustomerIntent {
    if (ending.optOutRequested) return 'opt_out_dnd';
    if (ending.shouldHangup) return ending.intent || 'end_call';
    if (handover.trigger) return 'human_handover';
    if (reqs.callbackConfirmed) return 'callback_requested';
    if (reqs.preferredChannel === 'whatsapp' || reqs.followUpRequired) return 'follow_up_requested';
    if (reqs.busy) return 'busy';
    return 'info_request';
  }

  private buildClosingReply(
    lang: SupportedVoiceLanguage,
    optOutRequested: boolean,
    outcome?: string,
  ): string {
    const isGu = lang === 'gu' || lang === 'gu-en';
    const isHi = lang === 'hi' || lang === 'hi-en';
    if (optOutRequested) {
      if (isGu) return 'માફ કરશો, મેં તમારો નંબર DND માં અપડેટ કરી દીધો છે. હવે તમને અમારા તરફથી કોઈ કોલ નહીં આવે. શુભ દિન!';
      if (isHi) return 'माफ़ कीजिए, मैंने आपका नंबर DND में अपडेट कर दिया है। अब आपको हमारी तरफ़ से कोई कॉल नहीं आएगा। नमस्ते!';
      return 'Understood. I have marked your number as Do Not Disturb so you will not receive further calls from us. Have a good day.';
    }
    if (outcome === 'Not interested' || outcome === 'No requirement currently') {
      if (isGu) return 'બરાબર, તમારો કિંમતી સમય આપવા બદલ આભાર. ભવિષ્યમાં કોઈ જરૂર હોય તો અમને ચોક્કસ જણાવજો. નમસ્તે!';
      if (isHi) return 'जी ठीक है, अपना समय देने के लिए धन्यवाद। भविष्य में कभी कोई प्लान बने तो ज़रूर बताइएगा। नमस्ते!';
      return 'Understood, thank you very much for your time today. Feel free to reach out anytime in the future. Goodbye!';
    }
    if (isGu) return 'જી બિલકુલ, મેં તમારી વિગતો નોંધી લીધી છે અને કોલ અહીં પૂર્ણ કરું છું. તમારો દિવસ શુભ રહે, નમસ્તે!';
    if (isHi) return 'जी बिल्कुल, मैंने आपकी जानकारी नोट कर ली है और कॉल यहीं समाप्त कर रही हूँ। धन्यवाद, नमस्ते!';
    return 'Certainly, I have noted your details and will wrap up the call here. Thank you for your time, goodbye!';
  }

  private isSimilarOrRepeatedQuestion(
    candidate: string,
    history: VoiceCallTranscript[],
    reqs: Record<string, unknown> = {},
  ): boolean {
    const normalize = (s: string) =>
      s
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, '')
        .replace(/\s+/g, ' ')
        .trim();
    const recentAi = history
      .filter((h) => h.speaker === 'ai')
      .slice(-3)
      .map((h) => normalize(h.text));
    const normCand = normalize(candidate);
    if (!normCand) return true;

    const candTokens = new Set(normCand.split(' ').filter(Boolean));
    for (const prev of recentAi) {
      if (!prev) continue;
      if (prev === normCand) return true;
      const prevTokens = new Set(prev.split(' ').filter(Boolean));
      const intersection = [...candTokens].filter((t) => prevTokens.has(t)).length;
      const similarity = intersection / Math.max(candTokens.size, prevTokens.size, 1);
      if (similarity >= 0.72) return true;
    }

    // Check if candidate re-asks for an already-confirmed travel requirement slot (EN / HI / GU)
    const cLow = candidate.toLowerCase();
    if (
      reqs.destination &&
      /(?:which destination|where would you like|kis destination|kya destination|कहाँ जाना|कहां जाना|किस जगह|ક્યાં જવું)/i.test(cLow)
    ) {
      return true;
    }
    if (
      (reqs.adults || reqs.totalTravellers) &&
      /(?:how many (?:people|travellers|travelers|adults)|ketla loko|kitne log|कितने लोग|कितने एडल्ट|કેટલા લોકો)/i.test(cLow)
    ) {
      return true;
    }
    if (reqs.days && /(?:how many days|kitne din|ketla divas|कितने दिन|કેટલા દિવસ)/i.test(cLow)) {
      return true;
    }
    if (
      reqs.budget &&
      /(?:what is your (?:approximate )?budget|kitna budget|ketlu rakhwu|बजट कितना|બજેટ કેટલું)/i.test(cLow)
    ) {
      return true;
    }
    return false;
  }

  private buildContextualFallbackReply(
    lang: SupportedVoiceLanguage,
    reqs: Record<string, unknown>,
    altFallback?: string,
  ): string {
    if (altFallback) return altFallback;
    const isGu = lang === 'gu' || lang === 'gu-en';
    const isHi = lang === 'hi' || lang === 'hi-en';
    const dest = typeof reqs.destination === 'string' ? reqs.destination : '';
    if (dest && !reqs.days) {
      if (isGu) return `${dest} માટે સમજી ગયો! તમે કેટલા દિવસની ટ્રિપ પ્લાન કરી રહ્યા છો?`;
      if (isHi) return `${dest} के लिए नोट कर लिया है! आप कितने दिनों का ट्रिप प्लान कर रहे हैं?`;
      return `Got it for ${dest}. How many days are you planning to stay?`;
    }
    if (dest && !reqs.budget) {
      if (isGu) return `${dest} માટે અંદાજે બજેટ કેટલું વિચાર્યું છે?`;
      if (isHi) return `${dest} के लिए आपका अनुमानित बजट कितना रहेगा?`;
      return `Understood for ${dest}. Do you have an approximate budget in mind?`;
    }
    if (isGu) return 'બરાબર, મેં તમારી વિગતો અપડેટ કરી લીધી છે. આગળ બીજું કંઈ ખાસ ઉમેરવું છે?';
    if (isHi) return 'जी, मैंने आपकी जानकारी अपडेट कर ली है। क्या आप इसमें कुछ और जोड़ना चाहेंगे?';
    return 'Got it, I have updated those details for you. Is there anything else you would like to include?';
  }

  private preventRepetition(
    candidate: string,
    history: VoiceCallTranscript[],
    lang: SupportedVoiceLanguage,
    altFallback?: string,
    reqs: Record<string, unknown> = {},
  ): string {
    if (!this.isSimilarOrRepeatedQuestion(candidate, history, reqs)) {
      return candidate;
    }
    return this.buildContextualFallbackReply(lang, reqs, altFallback);
  }

  private async preventRepetitionWithRegen(opts: {
    candidate: string;
    utterance: string;
    history: VoiceCallTranscript[];
    lang: SupportedVoiceLanguage;
    reqs: Record<string, unknown>;
    apiKey?: string;
    systemPrompt?: string;
    altFallback?: string;
  }): Promise<string> {
    if (!this.isSimilarOrRepeatedQuestion(opts.candidate, opts.history, opts.reqs)) {
      return opts.candidate;
    }
    const langInstruction =
      opts.lang === 'hi' || opts.lang === 'hi-en'
        ? 'Hindi/Hinglish ONLY (never Gujarati)'
        : opts.lang === 'gu' || opts.lang === 'gu-en'
          ? 'Gujarati ONLY (never Hindi)'
          : opts.lang === 'ar'
            ? 'Arabic'
            : 'Indian English';

    // Attempt at most ONE context-aware regeneration when Gemini is available
    if (opts.apiKey && this.geminiService && opts.systemPrompt) {
      try {
        const regen = await this.geminiService.generateResponse({
          apiKey: opts.apiKey,
          systemPrompt: `${opts.systemPrompt}\nCRITICAL: Your previous draft "${opts.candidate}" repeated recent phrasing or already-known details. Generate ONE fresh, natural, concise sentence (under 22 words) in ${langInstruction} responding specifically to "${opts.utterance}" without repeating previous wording. Return ONLY plain spoken text (NO JSON, NO markdown code blocks).`,
          history: opts.history.slice(-6).map((h) => ({
            role: h.speaker === 'customer' ? 'user' : 'model',
            text: h.text,
          })),
          message: opts.utterance,
          temperature: 0.55,
          maxTokens: 110,
          timeoutMs: 2200,
        });
        const rawRegen = regen.text?.trim() || '';
        // Defense-in-depth: if Gemini still returned JSON despite plain-text instruction, extract replyText safely
        const parsedRegen = this.parseStructuredGeminiPayload(rawRegen, {
          uncertainEntities: [],
          needsClarification: false,
        });
        const regenText = parsedRegen.replyText.trim();
        if (
          regenText &&
          !/^\s*(?:```|\{)/.test(regenText) &&
          !/"replyText"\s*:/.test(regenText) &&
          !this.isSimilarOrRepeatedQuestion(regenText, opts.history, opts.reqs)
        ) {
          return regenText;
        }
      } catch {
        // Fall through cleanly to concise contextual fallback
      }
    }
    return this.buildContextualFallbackReply(opts.lang, opts.reqs, opts.altFallback);
  }

  private replaceUnicodeToken(str: string, token: string, replacement: string): string {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(?<=^|[^\\p{L}\\p{N}])${escaped}(?=$|[^\\p{L}\\p{N}])`, 'giu');
    return str.replace(regex, replacement);
  }

  private normalizeIndicDigitsAndTerms(text: string): string {
    const devanagariDigits = '०१२३४५६७८९';
    const gujaratiDigits = '૦૧૨૩૪૫૬૭૮૯';
    let out = text.replace(/[०-९]/g, (d) => String(devanagariDigits.indexOf(d))).replace(/[૦-૯]/g, (d) => String(gujaratiDigits.indexOf(d)));

    // Convert fractional Indic quantities first ("डेढ़ लाख", "ढाई लाख", "દોઢ લાખ", "અઢી લાખ")
    out = out
      .replace(/(?:डेढ़|दोढ़|દોઢ)\s*(?:लाख|લાખ|lakh|lakhs|lac)/giu, '1.5 lakh')
      .replace(/(?:ढाई|अढ़ाई|અઢી)\s*(?:लाख|લાખ|lakh|lakhs|lac)/giu, '2.5 lakh');

    // Guard against misreading "Star Utsav" or similar ambiguous non-numeric phrases: never convert non-number words
    const indicWordMap: Array<[string, string]> = [
      ['शून्य', '0'], ['શૂન્ય', '0'],
      ['एक', '1'], ['એક', '1'],
      ['दो', '2'], ['બે', '2'],
      ['तीन', '3'], ['ત્રણ', '3'],
      ['चार', '4'], ['ચાર', '4'],
      ['पांच', '5'], ['पाँच', '5'], ['પાંચ', '5'],
      ['छह', '6'], ['छः', '6'], ['छे', '6'], ['છ', '6'],
      ['सात', '7'], ['સાત', '7'],
      ['आठ', '8'], ['આઠ', '8'],
      ['नौ', '9'], ['નવ', '9'],
      ['दस', '10'], ['દસ', '10'],
      ['ग्यारह', '11'], ['અગિયાર', '11'],
      ['बारह', '12'], ['બાર', '12'],
      ['पंद्रह', '15'], ['પંદર', '15'],
      ['बीस', '20'], ['વીસ', '20'],
      ['पच्चीस', '25'], ['પચીસ', '25'],
      ['तीस', '30'], ['ત્રીસ', '30'],
      ['चालीस', '40'], ['ચાલીસ', '40'],
      ['पचास', '50'], ['પચાસ', '50'],
      ['साठ', '60'], ['સાઠ', '60'],
      ['सत्तर', '70'], ['સિત્તેર', '70'],
      ['अस्सी', '80'], ['એંસી', '80'],
      ['नब्बे', '90'], ['નેવું', '90'],
      ['सौ', 'hundred'], ['સો', 'hundred'],
      ['हज़ार', 'thousand'], ['हजार', 'thousand'], ['હજાર', 'thousand'],
      ['लाख', 'lakh'], ['લાખ', 'lakh'],
      ['करोड़', 'crore'], ['કરોડ', 'crore'],
      // Indic travel nouns
      ['एडल्ट्स', 'adults'], ['एडल्ट', 'adults'], ['वयस्क', 'adults'], ['વયસ્ક', 'adults'], ['એડલ્ટ', 'adults'],
      ['बच्चों', 'children'], ['बच्चे', 'children'], ['बच्चा', 'children'], ['બાળકો', 'children'], ['બાળક', 'children'],
      ['लोगों', 'people'], ['लोग', 'people'], ['सदस्य', 'members'], ['લોકો', 'people'], ['સભ્યો', 'members'],
      ['स्टार', 'star'], ['સ્ટાર', 'star'],
      ['रूम', 'room'], ['कमरे', 'rooms'], ['कमरा', 'room'], ['રૂમ', 'room'],
      ['दिनों', 'days'], ['दिन', 'days'], ['દિવસ', 'days'],
      ['रातें', 'nights'], ['रात', 'nights'], ['રાત', 'nights'],
      ['रुपये', 'rupees'], ['रुपया', 'rupees'], ['રૂપિયા', 'rupees'],
      ['बजट', 'budget'], ['બજેટ', 'budget'],
      ['फ़्लाइट', 'flight'], ['फ्लाइट', 'flight'], ['ફ્લાઇટ', 'flight'],
      ['होटल', 'hotel'], ['હોટલ', 'hotel'],
      ['लक्ज़री', 'luxury'], ['लग्जरी', 'luxury'], ['લક્ઝરી', 'luxury'],
      ['डीलक्स', 'deluxe'], ['ડીલક્સ', 'deluxe'],
      ['फैमिली', 'family'], ['परिवार', 'family'], ['ફેમિલી', 'family'],
      ['हनीमून', 'honeymoon'], ['હનીમૂન', 'honeymoon'],
    ];

    for (const [token, repl] of indicWordMap) {
      out = this.replaceUnicodeToken(out, token, repl);
    }

    const placeMap: Array<[string, string]> = [
      ['गोवा', 'Goa'], ['ગોવા', 'Goa'],
      ['दुबई', 'Dubai'], ['દુબઈ', 'Dubai'],
      ['कश्मीर', 'Kashmir'], ['કાશ્મીર', 'Kashmir'],
      ['केरला', 'Kerala'], ['केरल', 'Kerala'], ['કેરળ', 'Kerala'],
      ['बाली', 'Bali'], ['બાલી', 'Bali'],
      ['थाईलैंड', 'Thailand'], ['થાઈલેન્ડ', 'Thailand'],
      ['मालदीव', 'Maldives'], ['માલદીવ', 'Maldives'],
      ['सिंगापुर', 'Singapore'], ['સિંગાપોર', 'Singapore'],
      ['यूरोप', 'Europe'], ['યુરોપ', 'Europe'],
      ['मनाली', 'Manali'], ['મનાલી', 'Manali'],
      ['शिमला', 'Shimla'], ['શિમલા', 'Shimla'],
      ['स्विट्जरलैंड', 'Switzerland'], ['સ્વિટ્ઝર્લૅન્ડ', 'Switzerland'],
      ['पेरिस', 'Paris'], ['પેરિસ', 'Paris'],
      ['लंदन', 'London'], ['લંડન', 'London'],
      ['अबू धाबी', 'Abu Dhabi'], ['અબુ ધાબી', 'Abu Dhabi'],
      ['श्रीलंका', 'Sri Lanka'], ['શ્રીલંકા', 'Sri Lanka'],
      ['वियतनाम', 'Vietnam'], ['વિયેતનામ', 'Vietnam'],
      ['मलेशिया', 'Malaysia'], ['મલેશિયા', 'Malaysia'],
      ['मॉरीशस', 'Mauritius'], ['મોરેશિયસ', 'Mauritius'],
      ['लद्दाख', 'Ladakh'], ['લદાખ', 'Ladakh'],
      ['राजस्थान', 'Rajasthan'], ['રાજસ્થાન', 'Rajasthan'],
      ['अंडमान', 'Andaman'], ['આંદામાન', 'Andaman'],
      ['चारधाम', 'Chardham'], ['ચારધામ', 'Chardham'],
      ['केदारनाथ', 'Kedarnath'], ['કેદારનાથ', 'Kedarnath'],
      ['राजकोट', 'Rajkot'], ['રાજકોટ', 'Rajkot'],
      ['अहमदाबाद', 'Ahmedabad'], ['અમદાવાદ', 'Ahmedabad'],
      ['सूरत', 'Surat'], ['સુરત', 'Surat'],
      ['वडोदरा', 'Vadodara'], ['बड़ौदा', 'Vadodara'], ['વડોદરા', 'Vadodara'],
      ['मुंबई', 'Mumbai'], ['મુંબઈ', 'Mumbai'],
      ['दिल्ली', 'Delhi'], ['દિલ્હી', 'Delhi'],
      ['पुणे', 'Pune'], ['पुने', 'Pune'], ['પૂણે', 'Pune'],
      ['जयपुर', 'Jaipur'], ['જયપુર', 'Jaipur'],
      ['बेंगलुरु', 'Bengaluru'], ['બેંગલોર', 'Bengaluru'],
      ['जामनगर', 'Jamnagar'], ['જામનગર', 'Jamnagar'],
      ['भावनगर', 'Bhavnagar'], ['ભાવનગર', 'Bhavnagar'],
      ['गांधीनगर', 'Gandhinagar'], ['ગાંધીનગર', 'Gandhinagar'],
      ['उदयपुर', 'Udaipur'], ['ઉદયપુર', 'Udaipur'],
    ];
    for (const [token, repl] of placeMap) {
      out = this.replaceUnicodeToken(out, token, repl);
    }

    // Map known Indian departure city postpositions ("Rajkot से Goa" / "rajkot se goa" / "રાજકોટ થી ગોવા" -> "from Rajkot Goa")
    const knownCityAlt =
      'rajkot|ahmedabad|surat|vadodara|baroda|mumbai|delhi|pune|jaipur|bengaluru|bangalore|jamnagar|bhavnagar|gandhinagar|udaipur|hyderabad|chennai|kolkata|indore|nagpur|goa|dubai|kerala|manali|shimla';
    out = out.replace(
      new RegExp(`(?<=^|[^\\p{L}\\p{N}])(${knownCityAlt})\\s+(?:से|થી|se|thi)(?=$|[^\\p{L}\\p{N}])`, 'giu'),
      (_m, city) => `from ${city}`,
    );

    return out;
  }

  private normalizeSpokenNumbers(text: string): string {
    const indicReady = this.normalizeIndicDigitsAndTerms(text);
    const preNormalized = indicReady.replace(
      /\b(do|be|char)\s+(sau|thousand|hajar|hazaar|lakh|lakhs|lac|lacs|crore|din|divas|log|loko|people|persons|members|adults?|child(?:ren)?|kids?|rooms?|days?|nights?|star|rupees|baje|vage)\b/gi,
      (_m, numWord, suffix) => {
        const w = String(numWord).toLowerCase();
        const val = w === 'char' ? '4' : '2';
        return `${val} ${suffix}`;
      },
    );

    const units: Record<string, number> = {
      zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
      ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
      seventeen: 17, eighteen: 18, nineteen: 19,
      ek: 1, tran: 3, panch: 5, chha: 6, saat: 7, aath: 8, nau: 9, das: 10,
      teen: 3, paanch: 5,
    };
    const tens: Record<string, number> = {
      twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
      bees: 20, tees: 30, chalis: 40, pachas: 50, saath: 60, sattar: 70, assi: 80, nabbe: 90,
    };
    const scales: Record<string, number> = {
      hundred: 100, sau: 100,
      thousand: 1000, hajar: 1000, hazaar: 1000,
      lakh: 100000, lakhs: 100000, lac: 100000, lacs: 100000,
      crore: 10000000,
    };

    const wordPattern =
      '(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|ek|tran|panch|paanch|chha|saat|aath|nau|das|teen|bees|tees|chalis|pachas|saath|sattar|assi|nabbe|hundred|sau|thousand|hajar|hazaar|lakh|lakhs|lac|lacs|crore|\\d+(?:\\.\\d+)?)';
    const seqRegex = new RegExp(`\\b(${wordPattern}(?:[\\s-]+${wordPattern})*)\\b`, 'gi');

    return preNormalized.replace(seqRegex, (full) => {
      const tokens = full.toLowerCase().split(/[\s-]+/).filter(Boolean);
      const hasWordNumber = tokens.some((t) => !(t in scales) && (t in units || t in tens));
      const hasScale = tokens.some((t) => t in scales);
      if (!hasWordNumber && !hasScale) return full;

      let total = 0;
      let current = 0;
      let parsedAny = false;

      for (const tok of tokens) {
        if (/^\d+(?:\.\d+)?$/.test(tok)) {
          current += Number(tok);
          parsedAny = true;
        } else if (tok in units) {
          current += units[tok];
          parsedAny = true;
        } else if (tok in tens) {
          current += tens[tok];
          parsedAny = true;
        } else if (tok in scales) {
          const s = scales[tok];
          if (s === 100) {
            current = (current || 1) * 100;
          } else {
            total += (current || 1) * s;
            current = 0;
          }
          parsedAny = true;
        }
      }
      if (!parsedAny) return full;
      const value = total + current;
      return Number.isFinite(value) ? String(value) : full;
    });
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

  private stripNegatedCorrections(normalizedLower: string): string {
    const out = normalizedLower
      .replace(/\bnot\s+interested\s+in\s+[a-z\s]{2,25}(?=[,;.]|\bwant\b|\bneed\b|\binstead\b|$)/gi, ' ')
      .replace(
        /(?:^|[\s,])(?:not|nahi|nahin|नहीं|नही|નથી|નહીં)\s+(?:\d[\d,.\s]*(?:star|adults?|children|kids?|people|rooms?|days?|nights?|lakh|thousand|k|rupees)?|[a-z]{3,20})(?=\s*(?:,|nahi|nahin|नहीं|नही|નથી|નહીં|\bmake\b|\bwant\b|\binstead\b|\d))/giu,
        ' ',
      )
      .replace(
        /(?:\d[\d,.\s]*(?:star|adults?|children|kids?|people|rooms?|days?|nights?|lakh|thousand|k|rupees)?|\b[a-z]{3,20})\s+(?:nahi|nahin|cancel|नहीं|नही|નથી|નહીં)(?=$|[\s,;.])/giu,
        ' ',
      );
    return out.replace(/\s+/g, ' ').trim();
  }

  detectSpeechAmbiguity(
    rawText: string,
    normalizedText: string,
    confidence?: number | null,
  ): { uncertainEntities: UncertainSpeechEntity[]; needsClarification: boolean } {
    const uncertainEntities: UncertainSpeechEntity[] = [];
    const lowerRaw = rawText.toLowerCase().trim();
    const lowerNorm = normalizedText.toLowerCase().trim();

    if (typeof confidence === 'number' && confidence < 0.65) {
      uncertainEntities.push({
        field: 'speech',
        rawPhrase: rawText.trim(),
        reason: `Low STT confidence (${confidence.toFixed(2)})`,
      });
    }

    const homophoneMatch = rawText.match(/\b(star\s+(?:utsav|utsaav|plus|gold|bharat|sports|channel)|utsav\s+hotel)\b/i);
    if (homophoneMatch) {
      uncertainEntities.push({
        field: 'hotel',
        rawPhrase: homophoneMatch[1].trim(),
        possibleInterpretation: '7 Star hotel category vs specific hotel name',
        reason: 'Ambiguous STT phrase resembling a hotel star category or unverified hotel name',
      });
    } else if (
      /\b(?:koi|kuch|something|maybe|like|some|jaisa|aisa|shayad|pata nahi|कोई|कुछ|શાયદ|કંઈક)\s+(?:[a-z\p{L}]+\s+){0,2}(?:hotel|resort|होटल|હોટલ)\b/iu.test(
        lowerNorm,
      ) ||
      /\b(?:hotel|resort|होटल|હોટલ)\s+(?:koi|kuch|something|naam|star|कोई|कुछ|કંઈક)\b/iu.test(lowerNorm) ||
      (/\b(?:hotel|होटल|હોટલ)\b/iu.test(lowerNorm) && /(\.{2,}|…|\?\?)/.test(rawText))
    ) {
      uncertainEntities.push({
        field: 'hotel',
        rawPhrase: rawText.trim(),
        possibleInterpretation: 'Hotel category vs specific hotel name',
        reason: 'Ambiguous or incomplete hotel reference requires customer clarification',
      });
    } else if (
      /\bstar\b/i.test(lowerRaw) &&
      !/\b[3457]\s*star\b/i.test(lowerNorm) &&
      !/\b(?:three|four|five|seven|3|4|5|7)\s*star\b/i.test(lowerNorm)
    ) {
      uncertainEntities.push({
        field: 'hotel',
        rawPhrase: rawText.trim(),
        possibleInterpretation: 'Hotel star category vs specific hotel name',
        reason: 'Unclear "star" mention without confirmed rating or hotel name',
      });
    }

    return {
      uncertainEntities,
      needsClarification: uncertainEntities.length > 0,
    };
  }

  private buildClarificationReply(
    lang: SupportedVoiceLanguage,
    uncertainEntities: UncertainSpeechEntity[],
  ): string {
    const isGu = lang === 'gu' || lang === 'gu-en';
    const isHi = lang === 'hi' || lang === 'hi-en';
    const hotelUncertain = uncertainEntities.find((e) => e.field === 'hotel');

    if (hotelUncertain) {
      const mentionsStarCategory =
        /category/i.test(hotelUncertain.possibleInterpretation || '') || /\bstar\b/i.test(hotelUncertain.rawPhrase);
      if (mentionsStarCategory) {
        if (isGu) return 'માફ કરશો, અવાજ સ્પષ્ટ નહોતો — શું તમે 7 સ્ટાર હોટલ કેટેગરીની વાત કરી રહ્યા છો કે કોઈ ખાસ હોટલનું નામ જણાવી રહ્યા છો?';
        if (isHi) return 'क्या आप सेवन स्टार होटल कैटेगरी की बात कर रहे हैं या किसी खास होटल का नाम बता रहे हैं?';
        return 'Sorry, I want to clarify — are you referring to a 7-star hotel category, or a specific hotel name?';
      }
      if (isGu) return 'માફ કરશો, હોટલનું નામ સ્પષ્ટ સંભળાયું નથી — શું તમે કોઈ ખાસ હોટલનું નામ અથવા 3, 4 કે 5 સ્ટાર કેટેગરી જણાવશો?';
      if (isHi) return 'माफ़ कीजिए, होटल का नाम ठीक से समझ नहीं आया — क्या आप किसी खास होटल का नाम या होटल कैटेगरी दोबारा बता सकते हैं?';
      return 'Sorry, I did not catch the hotel details clearly — could you share the specific hotel name or preferred star category?';
    }

    if (isGu) return 'માફ કરશો, અવાજ થોડો અસ્પષ્ટ હતો — શું તમે ફરીથી ધીમેથી જણાવશો?';
    if (isHi) return 'माफ़ कीजिए, आपकी आवाज़ थोड़ी अस्पष्ट थी — कृपया क्या आप अपनी बात एक बार फिर बता सकते हैं?';
    return 'Sorry, your voice was a bit unclear — could you please repeat that once more?';
  }

  extractRequirementsFromText(
    text: string,
    existing: Record<string, unknown> = {},
    history: VoiceCallTranscript[] = [],
    confidence: number | null = null,
  ): Record<string, unknown> {
    const updated: Record<string, unknown> = { ...existing };
    const normalized = this.normalizeSpokenNumbers(text);
    const cleanedLower = this.stripNegatedCorrections(normalized.toLowerCase());
    const lower = normalized.toLowerCase();
    const ambiguity = this.detectSpeechAmbiguity(text, normalized, confidence);

    if (!('hotelName' in updated)) updated.hotelName = null;
    if (!('hotelCategory' in updated)) updated.hotelCategory = null;

    const nameStopWords = new Set([
      'planning', 'looking', 'calling', 'travelling', 'traveling', 'travel', 'interested', 'busy',
      'ok', 'okay', 'fine', 'good', 'sorry', 'not', 'trying', 'booking', 'searching', 'asking',
      'from', 'here', 'going', 'speaking', 'want', 'need', 'actually', 'very', 'sure', 'tamne',
      'tamaru', 'bolu', 'karu', 'chhu', 'hoon', 'hai', 'just', 'still', 'also', 'calling', 'happy',
      'glad', 'ready', 'getting', 'making', 'telling', 'free', 'available', 'hotel', 'star',
    ]);
    const nameMatch = text.match(/\b(?:my name is|this is|i am|i'm|myself|mera naam|mara naam|hu)\s+([a-zA-Z]{2,20})(?:\s+([a-zA-Z]{2,20}))?/i);
    if (nameMatch) {
      const first = nameMatch[1];
      const second = nameMatch[2];
      if (!nameStopWords.has(first.toLowerCase())) {
        const cleanParts = [first];
        if (second && !nameStopWords.has(second.toLowerCase()) && !/^(bolu|hoon|calling|from|here|speaking)$/i.test(second)) {
          cleanParts.push(second);
        }
        updated.customerName = cleanParts
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
          .join(' ');
      }
    }

    let textWithoutFromClause = cleanedLower;
    const fromMatches = Array.from(cleanedLower.matchAll(/\bfrom\s+([a-z]{3,20})\b/gi));
    const validFrom = fromMatches.filter(
      (m) =>
        !/\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|tomorrow|today|me|you|\d)\b/i.test(
          m[1],
        ),
    );
    if (validFrom.length > 0) {
      const latestFrom = validFrom[validFrom.length - 1];
      updated.departureCity = latestFrom[1].charAt(0).toUpperCase() + latestFrom[1].slice(1).toLowerCase();
      textWithoutFromClause = textWithoutFromClause.replace(latestFrom[0], ' ');
    }

    const destMatches = Array.from(
      textWithoutFromClause.matchAll(
        /\b(dubai|singapore|kashmir|europe|bali|thailand|maldives|goa|kerala|manali|shimla|switzerland|paris|london|abu dhabi|sri lanka|vietnam|malaysia|mauritius|ladakh|rajasthan|andaman|chardham|kedarnath)\b/gi,
      ),
    );
    if (destMatches.length > 0) {
      const chosenDest = destMatches[destMatches.length - 1][1];
      updated.destination = chosenDest
        .split(' ')
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
        .join(' ');
    }

    const monthNames =
      '(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)';
    const dateTokenRegex = new RegExp(
      `\\b(\\d{1,2}(?:st|nd|rd|th)?\\s+${monthNames}|${monthNames}(?:\\s+\\d{1,2}(?:st|nd|rd|th)?)?|\\d{1,2}[/-]\\d{1,2}(?:[/-]\\d{2,4})?)\\b`,
      'i',
    );
    const returnMatch = normalized.match(
      new RegExp(
        `(?:\\bto\\b|\\btill\\b|\\buntil\\b|\\breturn(?:ing)?(?:\\s+on)?\\b)\\s+(${monthNames}\\s+\\d{1,2}(?:st|nd|rd|th)?|\\d{1,2}(?:st|nd|rd|th)?\\s+${monthNames}|\\d{1,2}[/-]\\d{1,2}(?:[/-]\\d{2,4})?)`,
        'i',
      ),
    );
    if (returnMatch) {
      updated.returnDate = returnMatch[1].trim();
    }

    const dateTextForStart = returnMatch ? normalized.replace(returnMatch[0], ' ') : normalized;
    const monthMatch = dateTextForStart.match(dateTokenRegex);
    const flexCue = /\b(flexible|approx|around|anytime|end of|start of|first week|mid)\b/i.test(lower);
    if (monthMatch) {
      updated.travelStartDate = monthMatch[1].trim();
      const hasExactDay = /\d/.test(monthMatch[1]);
      updated.flexibleDate = !hasExactDay || flexCue;
    } else if (/\b(next month|next week|this weekend|diwali|summer|winter|holi)\b/i.test(lower)) {
      updated.travelStartDate = lower.match(/\b(next month|next week|this weekend|diwali|summer|winter|holi)\b/i)?.[0];
      updated.flexibleDate = true;
    }

    const budgetMatch =
      cleanedLower.match(
        /(?:under|budget(?:\s+(?:is|of|around))?|around|upto|up\s+to|approx(?:imately)?|rs\.?|inr|usd|aed|eur|gbp|\$|₹)\s*(\d[\d,]*(?:\.\d+)?)\s*(k|lakhs?|lac|rupees|inr|dollars?|usd|aed)?\b/i,
      ) ||
      cleanedLower.match(/\b(\d[\d,]*(?:\.\d+)?)\s*(k|lakhs?|lac|rupees|dollars?|usd|aed)\b/i) ||
      cleanedLower.match(/\b(\d[\d,]{3,7})\b()/i);
    if (budgetMatch) {
      let amount = Number(budgetMatch[1].replace(/,/g, ''));
      const unit = (budgetMatch[2] || '').toLowerCase();
      if (unit === 'k') amount *= 1000;
      if (unit.startsWith('lakh') || unit === 'lac') amount *= 100000;
      const isLikelyYear = !unit && amount >= 2020 && amount <= 2035 && !/\b(budget|under|rs|inr|rupees|usd|aed|\$|₹)\b/i.test(cleanedLower);
      const looksLikePhone = !unit && String(Math.round(amount)).length >= 10;
      if (!isLikelyYear && !looksLikePhone && Number.isFinite(amount) && amount >= 500) {
        updated.budget = Math.round(amount);
        if (/\b(usd|dollars?)\b|\$/i.test(cleanedLower) || unit === 'usd' || unit.startsWith('dollar')) {
          updated.budgetCurrency = 'USD';
        } else if (/\b(aed|dirhams?)\b/i.test(cleanedLower) || unit === 'aed') {
          updated.budgetCurrency = 'AED';
        } else {
          updated.budgetCurrency = 'INR';
        }
        if (
          /\b(per person|per head|each|pp|har ek|vyakti)\b/i.test(cleanedLower) ||
          /पर\s*पर्सन|प्रति\s*व्यक्ति|પર\s*પર્સન/u.test(text)
        ) {
          updated.budgetType = 'per_person';
        } else if (/\b(total|overall|combined|all together|whole family|sab milake|package budget)\b/i.test(cleanedLower)) {
          updated.budgetType = 'total';
        }
      }
    }

    const adultsMatch = cleanedLower.match(/(\d+)\s*(?:adults?)\b/i);
    const childrenMatch = cleanedLower.match(/(\d+)\s*(?:child|children|kids?)\b/i);
    const peopleMatch = cleanedLower.match(/(\d+)\s*(?:people|persons|members|pax|travellers?|travelers?|log|loko)\b/i);
    if (adultsMatch) {
      updated.adults = Number(adultsMatch[1]);
    } else if (peopleMatch) {
      const cnt = Number(peopleMatch[1]);
      updated.totalTravellers = cnt;
      updated.adults = cnt;
    }
    if (childrenMatch) {
      updated.children = Number(childrenMatch[1]);
      updated.totalTravellers = (Number(updated.adults || 0) || 0) + Number(childrenMatch[1]);
    } else if (adultsMatch && !peopleMatch) {
      updated.totalTravellers = Number(adultsMatch[1]) + (Number(updated.children || 0) || 0);
    }

    const roomsMatch = cleanedLower.match(/(\d+)\s*(?:rooms?|suites?)\b/i);
    if (roomsMatch) updated.rooms = Number(roomsMatch[1]);

    const daysMatch = cleanedLower.match(/(\d+)\s*(?:days|day|din|divas)/i) || cleanedLower.match(/(\d+)\s*(?:nights|night)/i);
    if (daysMatch) updated.days = Number(daysMatch[1]);

    const hotelAmbiguous = ambiguity.uncertainEntities.some((e) => e.field === 'hotel' || e.field === 'speech');
    if (!hotelAmbiguous) {
      const catMatches = Array.from(
        cleanedLower.matchAll(/\b(3\s*star|4\s*star|5\s*star|7\s*star|luxury|resort|budget hotel|standard hotel|deluxe)\b/gi),
      );
      if (catMatches.length > 0) {
        const chosenCategory = catMatches[catMatches.length - 1][1].replace(/\s+/g, ' ').trim();
        updated.hotelCategory = chosenCategory;
        updated.hotelPreference = chosenCategory;
      }

      const namedHotelBefore = text.match(
        /\b([A-Z][A-Za-z&']{2,20}(?:\s+[A-Z][A-Za-z&']{2,20}){0,2})\s+(?:hotel|palace|residency|resort)\b/,
      );
      const namedHotelAfter = text.match(
        /\bhotel\s+([A-Z][A-Za-z&']{2,20}(?:\s+[A-Z][A-Za-z&']{2,20}){0,2})\b/,
      );
      const candidateHotel = (namedHotelBefore?.[1] || namedHotelAfter?.[1] || '').trim();
      if (
        candidateHotel &&
        !/\b(star|three|four|five|seven|luxury|budget|standard|deluxe|chahiye|utsav|plus|gold|koi|kuch|something)\b/i.test(
          candidateHotel,
        ) &&
        !/^\d/.test(candidateHotel)
      ) {
        updated.hotelName = candidateHotel;
        updated.hotelPreference =
          typeof updated.hotelCategory === 'string' && updated.hotelCategory
            ? `${candidateHotel} (${updated.hotelCategory})`
            : candidateHotel;
      }
    }

    if (/\b(without flight|no flight|exclude flight)\b/i.test(cleanedLower)) {
      updated.flightRequirements = 'Without flights';
    } else if (/\b(with flight|flights?|air ticket|airfare)\b/i.test(cleanedLower)) {
      updated.flightRequirements = 'Flights requested';
    }
    if (/\b(private cab|cab|tempo traveller|volvo|train|ac vehicle)\b/i.test(cleanedLower)) {
      updated.transportPreference = cleanedLower.match(/\b(private cab|cab|tempo traveller|volvo|train|ac vehicle)\b/i)?.[0];
    }

    const reqHits = text.match(
      /\b(jain\s+food|vegetarian|veg\s+meals?|non[- ]?veg|honeymoon\s+decor|anniversary\s+cake|early\s+check[- ]?in|late\s+check[- ]?out|wheelchair|senior\s+citizen|visa\s+assistance|photoshoot|scuba|sea\s+view|pool\s+villa)\b/gi,
    );
    if (reqHits && reqHits.length > 0) {
      const priorReqs =
        typeof updated.specialRequests === 'string' && updated.specialRequests
          ? updated.specialRequests.split(',').map((s) => s.trim()).filter(Boolean)
          : [];
      const mergedSpecial = Array.from(new Set([...priorReqs, ...reqHits.map((r) => r.trim())]));
      updated.specialRequests = mergedSpecial.join(', ');
    }

    const callbackCue =
      /\b(callback|call\s+me\s+back|call\s+later|call\s+me|please\s+call|schedule\s+(?:a\s+)?call|call\s+tomorrow|kal\s+call|kale\s+call|kale\s+phone|call\s+at)\b/i.test(
        lower,
      );
    const hasCallbackTimeOrDate =
      /\b(tomorrow|kal|kale|today|aaj|\d{1,2}(?::\d{2})?\s*(?:am|pm|vage|baje)|morning|afternoon|evening)\b/i.test(lower);
    const lastAiAskedCallback = Boolean(
      [...history].reverse().find((h) => h.speaker === 'ai' && /\b(callback|call back|convenient time|what time|kayo samay|kaunsa samay)\b/i.test(h.text)),
    );
    const negatedCall = /\b(don't call|do not call|stop calling|mat call|call na)\b/i.test(lower);

    if (!negatedCall && (callbackCue || (hasCallbackTimeOrDate && /\b(call|phone|time|samay)\b/i.test(lower)) || (lastAiAskedCallback && hasCallbackTimeOrDate))) {
      const datePart = text.match(
        /\b(tomorrow|kal|kale|today|aaj|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{1,2}\s+(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec))\b/i,
      )?.[0];
      const timePart = text.match(
        /\b(\d{1,2}(?::\d{2})?\s*(?:am|pm|vage|baje)|morning|afternoon|evening|subah|shaam|dopahar|sanj)\b/i,
      )?.[0];
      if (datePart) updated.callbackDate = datePart.trim();
      if (timePart) updated.callbackTime = timePart.trim();
      if (datePart || timePart) {
        updated.callbackTimezone = 'Asia/Kolkata';
        updated.followUpRequired = true;
        if (callbackCue || (lastAiAskedCallback && (datePart || timePart))) {
          updated.callbackConfirmed = true;
        }
      }
    }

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

  private isPrematureBookingSuggestion(reply: string, reqs: Record<string, unknown>, packages: TravelPackage[]): boolean {
    const coreMissing =
      !reqs.destination ||
      (!reqs.adults && !reqs.totalTravellers) ||
      !reqs.budget ||
      (!reqs.days && !reqs.travelStartDate);
    const asksBooking =
      /(?:\bbook\s+(?:kar|karo|karein|kar dein|kar du|it|flight|ticket|hotel)|confirm\s+booking|फ़्लाइट\s+बुक|फ्लाइट\s+बुक|बुक\s+कर\s+दें|બુક\s+કરી)/iu.test(
        reply,
      );
    return asksBooking && (coreMissing || packages.length === 0);
  }

  private fixMismatchedBudgetInReply(reply: string, reqs: Record<string, unknown>): string {
    if (typeof reqs.budget !== 'number' || !Number.isFinite(reqs.budget) || reqs.budget <= 0) {
      return reply;
    }
    const actual = Math.round(reqs.budget);
    const formattedActual = actual.toLocaleString('en-IN');
    return reply.replace(
      /(₹|Rs\.?|INR)\s*([\d,]+)(?!\s*(?:lakh|lakhs|lac|crore|k\b))/gi,
      (full, prefix: string, numStr: string) => {
        const spoken = Number(numStr.replace(/,/g, ''));
        if (!Number.isFinite(spoken) || spoken <= 0) return full;
        if (spoken === actual * 10 || spoken * 10 === actual) {
          return `${prefix === '₹' ? '₹' : `${prefix} `}${formattedActual}`;
        }
        return full;
      },
    );
  }

  private extractReplyTextFallback(raw: string): string | null {
    const match = /"replyText"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(raw);
    if (!match?.[1]) return null;
    try {
      return (JSON.parse(`"${match[1]}"`) as string).trim() || null;
    } catch {
      return match[1].replace(/\\"/g, '"').replace(/\\n/g, ' ').trim() || null;
    }
  }

  private parseStructuredGeminiPayload(
    rawText: string,
    ambiguity: { uncertainEntities: UncertainSpeechEntity[]; needsClarification: boolean },
  ): {
    replyText: string;
    confirmedUpdates: Record<string, unknown>;
    needsClarification: boolean;
  } {
    const stripped = rawText
      .trim()
      .replace(/```(?:json)?/gi, '')
      .replace(/```/g, '')
      .trim();
    const firstBrace = stripped.indexOf('{');
    const lastBrace = stripped.lastIndexOf('}');
    const jsonCandidate =
      firstBrace >= 0 && lastBrace > firstBrace ? stripped.slice(firstBrace, lastBrace + 1) : stripped;

    if (jsonCandidate.startsWith('{')) {
      try {
        const parsed = JSON.parse(jsonCandidate) as {
          replyText?: unknown;
          confirmedUpdates?: Record<string, unknown>;
          needsClarification?: unknown;
        };
        const safeUpdates: Record<string, unknown> = {};
        const allowedKeys = new Set([
          'destination',
          'departureCity',
          'travelStartDate',
          'returnDate',
          'days',
          'adults',
          'children',
          'totalTravellers',
          'rooms',
          'hotelCategory',
          'hotelName',
          'budget',
          'budgetType',
          'flightRequirements',
          'transportPreference',
          'specialRequests',
          'customerName',
          'tripType',
        ]);
        if (parsed.confirmedUpdates && typeof parsed.confirmedUpdates === 'object') {
          for (const [k, v] of Object.entries(parsed.confirmedUpdates)) {
            if (!allowedKeys.has(k) || v === null || v === undefined || v === '') continue;
            if (k === 'hotelName' && typeof v === 'string') {
              if (/^\s*[3457]\s*star\b/i.test(v)) {
                safeUpdates.hotelCategory = v.trim().toLowerCase();
                continue;
              }
              if (ambiguity.needsClarification || /\b(star\s+(?:utsav|plus|gold|bharat)|koi|kuch|something)\b/i.test(v)) {
                continue;
              }
            }
            if ((k === 'days' || k === 'adults' || k === 'children' || k === 'totalTravellers' || k === 'rooms' || k === 'budget') && typeof v !== 'number') {
              const num = Number(v);
              if (!Number.isFinite(num)) continue;
              safeUpdates[k] = num;
              continue;
            }
            safeUpdates[k] = v;
          }
          if (typeof safeUpdates.hotelName === 'string') {
            safeUpdates.hotelPreference =
              typeof safeUpdates.hotelCategory === 'string'
                ? `${safeUpdates.hotelName} (${safeUpdates.hotelCategory})`
                : safeUpdates.hotelName;
          } else if (typeof safeUpdates.hotelCategory === 'string') {
            safeUpdates.hotelPreference = safeUpdates.hotelCategory;
          }
        }
        return {
          replyText: typeof parsed.replyText === 'string' && parsed.replyText.trim() ? parsed.replyText.trim() : '',
          confirmedUpdates: safeUpdates,
          needsClarification: Boolean(parsed.needsClarification),
        };
      } catch {
        // Malformed or truncated JSON: extract replyText if present instead of leaking raw JSON
        const extracted = this.extractReplyTextFallback(stripped);
        if (extracted) {
          return { replyText: extracted, confirmedUpdates: {}, needsClarification: false };
        }
      }
    }
    if (/^\s*\{/.test(stripped) || /"replyText"\s*:/.test(stripped) || /"confirmedUpdates"\s*:/.test(stripped)) {
      const extracted = this.extractReplyTextFallback(stripped);
      return { replyText: extracted || '', confirmedUpdates: {}, needsClarification: false };
    }
    if (
      /^(?:here\s+is(?:\s+the)?(?:\s+json(?:\s+requested)?)?|here's\s+the\s+json|sure,?\s+here\s+is|below\s+is\s+the\s+json)\s*:?$/i.test(
        stripped,
      ) ||
      (/\bjson\b/i.test(stripped) && stripped.length < 80 && /^(?:here|sure|okay|certainly|below)\b/i.test(stripped))
    ) {
      return { replyText: '', confirmedUpdates: {}, needsClarification: false };
    }
    return { replyText: stripped, confirmedUpdates: {}, needsClarification: false };
  }

  async processTurn(input: VoiceTurnInput): Promise<VoiceTurnOutput> {
    const { call, utterance, history, contact, settings, confidence = null, sttLanguageCode = null } = input;
    const rawTranscript = utterance;
    const normalizedTranscript = this.normalizeSpokenNumbers(rawTranscript);
    const detectedLanguage = this.detectLanguage(rawTranscript, call.language, sttLanguageCode);

    if (this.isJarvisBdeMode(settings, rawTranscript, call.extractedRequirements || {})) {
      const bdeOut = await this.processBdeTurn({ ...input, settings }, detectedLanguage);
      return {
        ...bdeOut,
        rawTranscript,
        normalizedTranscript,
        uncertainEntities: [],
        needsClarification: false,
      };
    }

    const baseExisting: Record<string, unknown> = {
      ...(call.extractedRequirements || {}),
      ...(contact?.destination ? { destination: contact.destination } : {}),
      ...(contact?.budget ? { budget: contact.budget } : {}),
      ...(contact?.adults ? { adults: contact.adults } : {}),
    };
    const ambiguity = this.detectSpeechAmbiguity(rawTranscript, normalizedTranscript, confidence);
    const turnOnlyReqs = this.extractRequirementsFromText(rawTranscript, {}, history, confidence);
    const mergedReqs = this.extractRequirementsFromText(rawTranscript, baseExisting, history, confidence);
    const isPackageQuestion = !turnOnlyReqs.destination && this.isGeneralPlanOrPackageQuestion(rawTranscript);

    const ending = this.detectCallEndingIntent(rawTranscript, history);
    const handover = this.detectHandoverTrigger(rawTranscript);
    const intent = this.classifyIntent(mergedReqs, ending, handover);

    if (ending.shouldHangup) {
      const closingRaw = this.buildClosingReply(detectedLanguage, ending.optOutRequested, ending.outcome);
      const replyText = this.preventRepetition(closingRaw, history, detectedLanguage, closingRaw, mergedReqs);
      return {
        replyText,
        rawTranscript,
        normalizedTranscript,
        uncertainEntities: ambiguity.uncertainEntities,
        needsClarification: false,
        detectedLanguage,
        nextStage: 'completed',
        extractedRequirements: mergedReqs,
        recommendedPackages: [],
        selectedPackageId: call.selectedPackageId,
        shouldTransferToHuman: false,
        shouldHangup: true,
        optOutRequested: ending.optOutRequested,
        intent,
        offerWhatsAppShare: false,
        outcome: ending.outcome,
        geminiFirstTokenMs: null,
        geminiMs: 0,
        usedFallbackReply: false,
      };
    }

    const packages =
      isPackageQuestion && !turnOnlyReqs.destination
        ? (await this.packagesService.list({ activeOnly: true, take: 5 })).items
        : await this.searchMatchingPackages(mergedReqs);

    if (isPackageQuestion) {
      if (packages.length > 0) {
        const fastPlanReply = this.buildDeterministicReply(
          detectedLanguage,
          mergedReqs,
          packages,
          false,
          baseExisting,
          true,
        );
        return {
          replyText: this.preventRepetition(fastPlanReply, history, detectedLanguage, fastPlanReply, mergedReqs),
          rawTranscript,
          normalizedTranscript,
          uncertainEntities: ambiguity.uncertainEntities,
          needsClarification: false,
          detectedLanguage,
          nextStage: 'package_explain',
          extractedRequirements: mergedReqs,
          recommendedPackages: packages,
          selectedPackageId: packages[0]?.id || call.selectedPackageId,
          shouldTransferToHuman: false,
          shouldHangup: false,
          intent,
          offerWhatsAppShare: false,
          geminiFirstTokenMs: null,
          geminiMs: 0,
          usedFallbackReply: false,
        };
      }
      const popularReply =
        detectedLanguage === 'gu' || detectedLanguage === 'gu-en'
          ? 'અમારી પાસે ગોવા, દુબઈ, મનાલી, કાશ્મીર, સિંગાપોર અને થાઈલેન્ડ માટે કસ્ટમ ટૂર પેકેજ ઉપલબ્ધ છે. તમને કયા સ્થળ માટે પેકેજ જોઈએ છે?'
          : detectedLanguage === 'hi' || detectedLanguage === 'hi-en'
            ? 'हमारे पास गोवा, दुबई, मनाली, कश्मीर, सिंगापुर और थाईलैंड के कस्टम टूर पैकेज उपलब्ध हैं। आप किस जगह के लिए पैकेज देखना चाहेंगे?'
            : 'We offer custom holiday packages for Goa, Dubai, Manali, Kashmir, Singapore, and Thailand. Which destination are you interested in?';
      return {
        replyText: this.preventRepetition(popularReply, history, detectedLanguage, popularReply, mergedReqs),
        rawTranscript,
        normalizedTranscript,
        uncertainEntities: ambiguity.uncertainEntities,
        needsClarification: false,
        detectedLanguage,
        nextStage: 'package_explain',
        extractedRequirements: mergedReqs,
        recommendedPackages: [],
        selectedPackageId: call.selectedPackageId,
        shouldTransferToHuman: false,
        shouldHangup: false,
        intent,
        offerWhatsAppShare: false,
        geminiFirstTokenMs: null,
        geminiMs: 0,
        usedFallbackReply: false,
      };
    }

    if (handover.trigger) {
      const handoverText = this.preventRepetition(
        'Certainly, I am transferring you to our senior travel executive right away and sharing your details so you do not have to repeat anything.',
        history,
        detectedLanguage,
        'I am connecting you to our travel specialist right now.',
        mergedReqs,
      );
      return {
        replyText: handoverText,
        rawTranscript,
        normalizedTranscript,
        uncertainEntities: ambiguity.uncertainEntities,
        needsClarification: false,
        detectedLanguage,
        nextStage: 'handover',
        extractedRequirements: mergedReqs,
        recommendedPackages: packages,
        selectedPackageId: call.selectedPackageId,
        shouldTransferToHuman: true,
        transferReason: handover.reason,
        shouldHangup: false,
        intent,
        offerWhatsAppShare: false,
        geminiFirstTokenMs: null,
        geminiMs: 0,
        usedFallbackReply: false,
      };
    }

    // Immediate STT ambiguity safeguard (e.g. "Star Utsav" / low confidence): never confirm unverified hotel or jump to booking
    if (ambiguity.needsClarification) {
      const clarReply = this.buildClarificationReply(detectedLanguage, ambiguity.uncertainEntities);
      const finalReqs: Record<string, unknown> = {
        ...mergedReqs,
        uncertainEntities: ambiguity.uncertainEntities,
      };
      return {
        replyText: clarReply,
        rawTranscript,
        normalizedTranscript,
        uncertainEntities: ambiguity.uncertainEntities,
        needsClarification: true,
        detectedLanguage,
        nextStage: 'requirements',
        extractedRequirements: finalReqs,
        recommendedPackages: packages,
        selectedPackageId: call.selectedPackageId,
        shouldTransferToHuman: false,
        shouldHangup: false,
        intent,
        offerWhatsAppShare: false,
        geminiFirstTokenMs: null,
        geminiMs: 0,
        usedFallbackReply: false,
      };
    }

    const nextStage = this.determineNextStage(call.conversationStage, mergedReqs, packages);
    const offerWhatsAppShare = /\b(whatsapp|send|share|details|itinerary|quote|quotation)\b/i.test(rawTranscript);

    const apiKey = await this.resolveGeminiApiKey();
    if (apiKey && this.geminiService) {
      const geminiStart = performance.now();
      try {
        const systemPrompt = this.buildSystemPrompt(
          detectedLanguage,
          nextStage,
          mergedReqs,
          packages,
          contact,
          history,
          ambiguity.uncertainEntities,
          confidence,
          isPackageQuestion,
        );
        const geminiRes = await this.geminiService.generateResponse({
          apiKey,
          systemPrompt,
          history: history.slice(-10).map((h) => ({
            role: h.speaker === 'customer' ? 'user' : 'model',
            text: h.text,
          })),
          message: rawTranscript,
          temperature: 0.25,
          maxTokens: 220,
          timeoutMs: 2400,
          thinkingBudget: 0,
          responseMimeType: 'application/json',
        });
        if (geminiRes.text?.trim()) {
          const parsedGem = this.parseStructuredGeminiPayload(geminiRes.text, ambiguity);
          const refinedReqs = { ...mergedReqs, ...parsedGem.confirmedUpdates };
          let candidateReply = parsedGem.replyText;

          if (parsedGem.needsClarification && !candidateReply) {
            candidateReply = this.buildClarificationReply(detectedLanguage, ambiguity.uncertainEntities);
          } else if (!candidateReply) {
            candidateReply = this.buildDeterministicReply(detectedLanguage, refinedReqs, packages, offerWhatsAppShare, baseExisting);
          }

          if (this.isPrematureBookingSuggestion(candidateReply, refinedReqs, packages)) {
            candidateReply = this.buildDeterministicReply(detectedLanguage, refinedReqs, packages, offerWhatsAppShare, baseExisting);
          }

          const safeReplyRaw = await this.preventRepetitionWithRegen({
            candidate: candidateReply,
            utterance: rawTranscript,
            history,
            lang: detectedLanguage,
            reqs: refinedReqs,
            apiKey,
            systemPrompt,
          });
          const safeReply = this.fixMismatchedBudgetInReply(safeReplyRaw, refinedReqs);
          const geminiMs = Math.round((performance.now() - geminiStart) * 100) / 100;
          return {
            replyText: safeReply,
            rawTranscript,
            normalizedTranscript,
            uncertainEntities: ambiguity.uncertainEntities,
            needsClarification: parsedGem.needsClarification,
            detectedLanguage,
            nextStage: this.determineNextStage(call.conversationStage, refinedReqs, packages),
            extractedRequirements: refinedReqs,
            recommendedPackages: packages,
            selectedPackageId: packages[0]?.id || call.selectedPackageId,
            shouldTransferToHuman: false,
            shouldHangup: false,
            intent,
            offerWhatsAppShare,
            geminiFirstTokenMs: null,
            geminiMs,
            usedFallbackReply: false,
          };
        }
      } catch {
        // Fall through to deterministic grounded response
      }
    }

    const rawDeterministic = this.buildDeterministicReply(
      detectedLanguage,
      mergedReqs,
      packages,
      offerWhatsAppShare,
      baseExisting,
      isPackageQuestion,
    );
    const replyText = this.preventRepetition(rawDeterministic, history, detectedLanguage, undefined, mergedReqs);
    return {
      replyText,
      rawTranscript,
      normalizedTranscript,
      uncertainEntities: ambiguity.uncertainEntities,
      needsClarification: false,
      detectedLanguage,
      nextStage,
      extractedRequirements: mergedReqs,
      recommendedPackages: packages,
      selectedPackageId: packages[0]?.id || call.selectedPackageId,
      shouldTransferToHuman: false,
      shouldHangup: false,
      intent,
      offerWhatsAppShare,
      geminiFirstTokenMs: null,
      geminiMs: 0,
      usedFallbackReply: true,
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
    history: VoiceCallTranscript[] = [],
    uncertainEntities: UncertainSpeechEntity[] = [],
    confidence: number | null = null,
    isPackageQuestion = false,
  ): string {
    const pkgContext = packages
      .map(
        (p) =>
          `- ${p.name} (${p.packageCode}): ${p.destination}, ${p.duration}, Price: ${p.currency} ${p.pricePerPerson}/person (Starting ${p.startingPrice}), Hotel Category: ${p.hotelCategory || 'Standard'}`,
      )
      .join('\n');

    const missingFields = [
      !reqs.destination && 'destination',
      !reqs.days && !reqs.travelStartDate && 'days_or_travelStartDate',
      !reqs.adults && !reqs.totalTravellers && 'travellers',
      !reqs.budget && 'budget',
      !reqs.hotelCategory && !reqs.hotelName && 'hotelCategory',
    ].filter(Boolean);

    return [
      'You are Aarav, an experienced, warm human-like travel consultant at Jainam Tours & Travellers.',
      'Return valid JSON matching this schema: {"replyText": string, "confirmedUpdates": object, "needsClarification": boolean, "uncertainFields": string[]}.',
      'If asked whether you are AI, answer honestly. Never pretend to be human.',
      `Respond strictly in ${
        lang === 'hi' || lang === 'hi-en'
          ? 'natural conversational Hindi (Devanagari script or clean Hinglish) — NEVER switch to Gujarati'
          : lang === 'gu' || lang === 'gu-en'
            ? 'natural conversational Gujarati (Gujarati script) — NEVER switch to Hindi'
            : lang === 'ar'
              ? 'Arabic'
              : 'warm Indian English'
      } in 1-2 short sentences.`,
      history.length > 0
        ? 'Greeting was already spoken earlier. NEVER repeat greetings or echo earlier phrasing.'
        : 'Keep opening warm and brief.',
      'HUMAN CONSULTANT RULES:',
      '1. Speak like a real human travel consultant on a phone call (NOT a scripted bot). Answer the customer\'s direct question FIRST using the verified packages below. If the customer shared new details, briefly acknowledge ONLY those new details, then ask STRICTLY ONE short question per turn (NEVER combine two questions like "kitne log aur kitne din" in one turn). NEVER pretend old CRM profile details were newly stated in this turn.',
      isPackageQuestion
        ? '1b. The customer is asking what plans/packages are available right now — list 2-3 verified package options below clearly with destination/duration/starting price, then ask which destination they prefer.'
        : '1b. Keep replies crisp (1-2 short natural sentences) with no unnecessary filler.',
      '2. NEVER jump to flight/hotel booking questions ("book kar dein?") before destination, travellers, days/dates, budget, and hotel category are confirmed and packages explained.',
      '3. Keep hotelName and hotelCategory SEPARATE. A star rating like "7 Star" is hotelCategory, NEVER hotelName.',
      '4. If a phone transcript word is ambiguous or sounds like a misheard STT error (such as "Star Utsav" resembling "7 Star" or an unknown hotel), DO NOT assume it is a confirmed hotel or auto-convert it; set needsClarification=true and politely ask one clarification question.',
      '5. NEVER invent availability, flight prices, hotel names, dates, or departure cities.',
      '6. If the customer corrects an earlier value, update it smoothly and move forward.',
      '7. NEVER re-ask any field already present in CONFIRMED REQUIREMENTS.',
      `Current stage: ${stage}. STT Confidence: ${confidence === null ? 'unavailable' : confidence.toFixed(2)}.`,
      `Known CRM customer: ${contact ? `${contact.name} (${contact.leadStatus})` : 'New caller'}.`,
      `CONFIRMED REQUIREMENTS: ${JSON.stringify(
        typeof reqs.budget === 'number' && reqs.budget > 0
          ? {
              ...reqs,
              budgetFormatted: `INR ${Number(reqs.budget).toLocaleString('en-IN')}${
                reqs.budget >= 100000 ? ` (${Number((reqs.budget / 100000).toFixed(2))} lakh)` : ''
              }`,
            }
          : reqs,
      )}.`,
      `MISSING CORE REQUIREMENTS: ${missingFields.join(', ') || 'none'}.`,
      `UNCERTAIN / AMBIGUOUS STT SIGNALS: ${uncertainEntities.length > 0 ? JSON.stringify(uncertainEntities) : 'none'}.`,
      'ONLY reference verified packages from this list:',
      pkgContext || 'No exact package match yet; clarify requirements or offer a human specialist.',
    ].join('\n');
  }

  private buildDeterministicReply(
    lang: SupportedVoiceLanguage,
    reqs: Record<string, unknown>,
    packages: TravelPackage[],
    offerWhatsApp: boolean,
    prevReqs: Record<string, unknown> = {},
    isPackageQuestion = false,
  ): string {
    const isGu = lang === 'gu' || lang === 'gu-en';
    const isHi = lang === 'hi' || lang === 'hi-en';

    if (isPackageQuestion && packages.length > 0) {
      const top = packages
        .slice(0, 3)
        .map((p) => `${p.name} (${p.destination}, ${p.duration}, ${p.currency} ${p.pricePerPerson})`)
        .join('; ');
      if (isGu) {
        return `અમારી પાસે આ મુખ્ય ટૂર પેકેજ ઉપલબ્ધ છે: ${top}. તમને કયું ડેસ્ટિનેશન વધુ પસંદ છે?`;
      }
      if (isHi) {
        return `हमारे पास ये मुख्य टूर प्लान उपलब्ध हैं: ${top}। इनमें से आप किस डेस्टिनेशन के लिए प्लान देख रहे हैं?`;
      }
      return `We currently offer these tour plans: ${top}. Which destination would you like to explore?`;
    }

    const ackPartsHi: string[] = [];
    const ackPartsGu: string[] = [];
    const ackPartsEn: string[] = [];
    if (reqs.departureCity && reqs.departureCity !== prevReqs.departureCity) {
      ackPartsHi.push(`${reqs.departureCity} से`);
      ackPartsGu.push(`${reqs.departureCity} થી`);
      ackPartsEn.push(`departing from ${reqs.departureCity}`);
    }
    if (reqs.destination && reqs.destination !== prevReqs.destination) {
      ackPartsHi.push(`${reqs.destination} की ट्रिप`);
      ackPartsGu.push(`${reqs.destination} ની ટ્રિપ`);
      ackPartsEn.push(`${reqs.destination} trip`);
    }
    if (typeof reqs.adults === 'number' && reqs.adults !== prevReqs.adults) {
      ackPartsHi.push(`${reqs.adults} एडल्ट`);
      ackPartsGu.push(`${reqs.adults} એડલ્ટ`);
      ackPartsEn.push(`${reqs.adults} adults`);
    }
    if (typeof reqs.budget === 'number' && reqs.budget !== prevReqs.budget) {
      const formattedBudget = Number(reqs.budget).toLocaleString('en-IN');
      ackPartsHi.push(`${formattedBudget} रुपये का बजट`);
      ackPartsGu.push(`${formattedBudget} રૂપિયાનું બજેટ`);
      ackPartsEn.push(`budget of ${reqs.budgetCurrency || 'INR'} ${formattedBudget}`);
    }
    if (typeof reqs.hotelCategory === 'string' && reqs.hotelCategory !== prevReqs.hotelCategory) {
      ackPartsHi.push(`${reqs.hotelCategory} होटल कैटेगरी`);
      ackPartsGu.push(`${reqs.hotelCategory} હોટલ કેટેગરી`);
      ackPartsEn.push(`${reqs.hotelCategory} hotel category`);
    } else if (typeof reqs.hotelName === 'string' && reqs.hotelName !== prevReqs.hotelName) {
      ackPartsHi.push(`${reqs.hotelName} होटल`);
      ackPartsGu.push(`${reqs.hotelName} હોટલ`);
      ackPartsEn.push(`${reqs.hotelName} hotel`);
    }

    const ackHi = ackPartsHi.length > 0 ? `जी, ${ackPartsHi.join(' और ')} नोट कर लिया है। ` : '';
    const ackGu = ackPartsGu.length > 0 ? `જી, ${ackPartsGu.join(' અને ')} નોંધી લીધું છે. ` : '';
    const ackEn = ackPartsEn.length > 0 ? `Got it, I have noted ${ackPartsEn.join(' and ')}. ` : '';

    if (!reqs.destination) {
      if (isGu) return `${ackGu || 'નમસ્તે! જૈનમ ટુર્સ એન્ડ ટ્રાવેલ્સમાં આપનું સ્વાગત છે. '}તમે કયા ડેસ્ટિનેશન પર જવાનો પ્લાન કરી રહ્યા છો?`;
      if (isHi) return `${ackHi || 'नमस्ते! जैनम टूर्स एंड ट्रैवल्स में आपका स्वागत है। '}आप किस डेस्टिनेशन पर जाने का प्लान कर रहे हैं?`;
      return `${ackEn || 'Thank you for calling Jainam Tours & Travellers. '}Which destination are you planning to visit?`;
    }

    if (!reqs.days) {
      if (isGu) return `${ackGu}તમે ${reqs.destination} માં કેટલા દિવસની ટ્રિપ પ્લાન કરી રહ્યા છો?`;
      if (isHi) return `${ackHi}आप ${reqs.destination} में कितने दिन का ट्रिप प्लान कर रहे हैं?`;
      return `${ackEn}How many days are you planning for your ${reqs.destination} trip?`;
    }

    if (!reqs.adults && !reqs.totalTravellers) {
      if (isGu) return `${ackGu}તમારી સાથે કેટલા એડલ્ટ્સ અને બાળકો ટ્રાવેલ કરવાના છે?`;
      if (isHi) return `${ackHi}आपके साथ कितने एडल्ट और बच्चे ट्रैवल करने वाले हैं?`;
      return `${ackEn}How many travellers will be joining the trip?`;
    }

    if (!reqs.budget) {
      if (isGu) return `${ackGu}તમારું અંદાજિત બજેટ કેટલું રાખ્યું છે?`;
      if (isHi) return `${ackHi}आपका अनुमानित बजट लगभग कितना है?`;
      return `${ackEn}What is your approximate budget?`;
    }

    if (offerWhatsApp && packages.length > 0) {
      const p = packages[0];
      if (isGu) return `ચોક્કસ! હું ${p.name} પેકેજની વિગતો તમારા WhatsApp પર મોકલી રહ્યો છું.`;
      if (isHi) return `जी बिल्कुल! मैं ${p.name} पैकेज की पूरी जानकारी आपके WhatsApp पर भेज रहा हूँ।`;
      return `Perfect! I can share the full details of ${p.name} on your WhatsApp. Shall I send it now?`;
    }

    if (packages.length > 0) {
      const p = packages[0];
      const highlights = Array.isArray(p.itinerary) && p.itinerary.length > 0
        ? p.itinerary.slice(0, 2).map((d: { title?: string }) => d.title).filter(Boolean).join(', ')
        : p.description?.slice(0, 90) || '';
      if (isHi) {
        return `${ackHi}${p.destination} के लिए हमारा ${p.name} (${p.duration}) पैकेज ${p.currency} ${p.pricePerPerson} प्रति व्यक्ति से शुरू होता है, जिसमें ${p.hotelCategory || 'आरामदायक'} होटल शामिल है। क्या मैं इसकी पूरी डिटेल्स आपके WhatsApp पर भेज दूँ?`;
      }
      if (isGu) {
        return `${ackGu}${p.destination} માટે અમારું ${p.name} (${p.duration}) પેકેજ ${p.currency} ${p.pricePerPerson} પ્રતિ વ્યક્તિથી શરૂ થાય છે. શું હું આની સંપૂર્ણ વિગતો તમારા WhatsApp પર મોકલું?`;
      }
      return `${ackEn}For ${p.destination}, we have our ${p.name} package for ${p.duration}, starting at ${p.currency} ${p.pricePerPerson} per person. It includes ${p.hotelCategory || 'comfortable'} hotel stay${p.meals ? ` with ${p.meals}` : ''}${highlights ? `, covering ${highlights}` : ''}. Would you like me to share the itinerary on WhatsApp?`;
    }

    if (isHi) return `${ackHi}मैंने आपकी सभी डिटेल्स नोट कर ली हैं। क्या आप चाहेंगे कि हमारे ट्रैवल स्पेशलिस्ट आपको कस्टम पैकेज विकल्प शेयर करें?`;
    if (isGu) return `${ackGu}મેં તમારી બધી વિગતો નોંધી લીધી છે. શું અમારા ટ્રાવેલ સ્પેશિયાલિસ્ટ તમને કસ્ટમ પેકેજ વિકલ્પો મોકલે?`;
    return `${ackEn}I have noted your requirements for ${reqs.destination}. Would you like our travel specialist to share custom options with you?`;
  }

  private async processBdeTurn(
    input: VoiceTurnInput,
    detectedLanguage: SupportedVoiceLanguage,
  ): Promise<VoiceTurnOutput> {
    const { call, utterance, history, contact, settings } = input;
    const mergedReqs = this.extractBdeRequirements(utterance, call.extractedRequirements || {});
    const ending = this.detectCallEndingIntent(utterance, history);
    const intent = this.classifyIntent(mergedReqs, ending, { trigger: false });
    if (ending.shouldHangup) {
      const closingRaw = this.buildClosingReply(detectedLanguage, ending.optOutRequested, ending.outcome);
      const replyText = this.preventRepetition(closingRaw, history, detectedLanguage, closingRaw, mergedReqs);
      return {
        replyText,
        detectedLanguage,
        nextStage: 'completed',
        extractedRequirements: mergedReqs,
        recommendedPackages: [],
        selectedPackageId: null,
        shouldTransferToHuman: false,
        shouldHangup: true,
        optOutRequested: ending.optOutRequested,
        intent,
        offerWhatsAppShare: false,
        outcome: ending.outcome,
        geminiFirstTokenMs: null,
        geminiMs: 0,
        usedFallbackReply: false,
      };
    }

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
      const geminiStart = performance.now();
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
          timeoutMs: 2000,
          thinkingBudget: 0,
        });
        if (geminiRes.text?.trim()) {
          let safeReply = await this.preventRepetitionWithRegen({
            candidate: geminiRes.text.trim(),
            utterance,
            history,
            lang: detectedLanguage,
            reqs: mergedReqs,
            apiKey,
            systemPrompt,
          });
          if (this.isWrongLanguageReply(safeReply, detectedLanguage)) {
            safeReply = this.preventRepetition(
              this.buildBdeDeterministicReply(detectedLanguage, utterance, mergedReqs, history),
              history,
              detectedLanguage,
              undefined,
              mergedReqs,
            );
          }
          const geminiMs = Math.round((performance.now() - geminiStart) * 100) / 100;
          return {
            replyText: safeReply,
            detectedLanguage,
            nextStage,
            extractedRequirements: mergedReqs,
            recommendedPackages: [],
            selectedPackageId: null,
            shouldTransferToHuman: false,
            shouldHangup: false,
            intent,
            offerWhatsAppShare,
            outcome: typeof mergedReqs.outcome === 'string' ? mergedReqs.outcome : undefined,
            geminiFirstTokenMs: null,
            geminiMs,
            usedFallbackReply: false,
          };
        }
      } catch {
        // Fall through to grounded deterministic BDE reply
      }
    }

    const rawReply = this.buildBdeDeterministicReply(detectedLanguage, utterance, mergedReqs, history);
    const replyText = this.preventRepetition(rawReply, history, detectedLanguage, undefined, mergedReqs);
    return {
      replyText,
      detectedLanguage,
      nextStage,
      extractedRequirements: mergedReqs,
      recommendedPackages: [],
      selectedPackageId: null,
      shouldTransferToHuman: false,
      shouldHangup: false,
      intent,
      offerWhatsAppShare,
      outcome: typeof mergedReqs.outcome === 'string' ? mergedReqs.outcome : undefined,
      geminiFirstTokenMs: null,
      geminiMs: 0,
      usedFallbackReply: true,
    };
  }

  private isWrongLanguageReply(reply: string, lang: SupportedVoiceLanguage): boolean {
    const text = (reply || '').trim();
    if (!text) return false;
    if (lang === 'hi' || lang === 'hi-en') {
      if (/[\u0900-\u097F]/.test(text)) return false;
      if (/\b(aap|aapke|aapko|hum|hamari|main|kya|hai|hain|ji|namaste|dhanyavaad|samajh|bata|kar|rahe|chahiye|theek|bilkul|koi|baat|nahi)\b/i.test(text)) {
        return false;
      }
      return true;
    }
    if (lang === 'gu' || lang === 'gu-en') {
      if (/[\u0A80-\u0AFF]/.test(text)) return false;
      if (/\b(tame|tamara|tamne|hu|chhe|cho|shu|barabar|aabhar|kaho|kem|nathi|vandho)\b/i.test(text)) {
        return false;
      }
      return true;
    }
    return false;
  }

  private buildBdeSystemPrompt(
    lang: SupportedVoiceLanguage,
    stage: ConversationStage,
    reqs: Record<string, unknown>,
    history: VoiceCallTranscript[],
    contact?: CrmContact | null,
    customOverride?: string | null,
  ): string {
    const strictLangRule =
      lang === 'gu' || lang === 'gu-en'
        ? 'CRITICAL LANGUAGE RULE: Customer spoke Gujarati. You MUST reply in natural Gujarati (ગુજરાતી) and NEVER reply in pure English.'
        : lang === 'hi' || lang === 'hi-en'
          ? 'CRITICAL LANGUAGE RULE: Customer spoke Hindi/Hinglish. You MUST reply in natural Hindi (Devanagari script or simple Hinglish) and NEVER reply in pure English.'
          : 'CRITICAL LANGUAGE RULE: Reply in clear, warm Indian English.';
    if (customOverride) {
      return `${customOverride}\n${strictLangRule}\nLanguage: ${lang}. Stage: ${stage}. Collected requirements: ${JSON.stringify(reqs)}. Never repeat greetings.`;
    }
    const introAlreadySpoken = history.some((h) => h.speaker === 'ai' && /nine years|9\+ years|digital transformation|ai and automation/i.test(h.text));
    return [
      'You are Priya, a polite, confident, conversational female AI Business Development Executive calling on behalf of Jarvis Technolabs.',
      'Jarvis Technolabs is a digital transformation and technology company with more than 9 years of experience in AI and automation, custom software, web and mobile applications, product engineering, cloud solutions, and technology modernization.',
      strictLangRule,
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
