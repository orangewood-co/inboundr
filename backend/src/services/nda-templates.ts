import type { INdaParty, INdaTemplateData } from "../models/nda.model";
import type {
  INdaTemplateClause,
  INdaTemplateContent,
  NdaTemplateKind,
} from "../models/nda-template.model";

export interface BuiltinNdaTemplate {
  id: string;
  name: string;
  description: string;
  kind: NdaTemplateKind;
  content: INdaTemplateContent;
}

export const NDA_TEMPLATE_PLACEHOLDERS: Array<{ key: string; label: string }> = [
  { key: "effective_date", label: "Effective date" },
  { key: "purpose", label: "Purpose of disclosure" },
  { key: "party_a_name", label: "Your company name" },
  { key: "party_a_address", label: "Your company address" },
  { key: "party_a_signatory", label: "Your signatory's name" },
  { key: "party_a_signatory_title", label: "Your signatory's title" },
  { key: "party_b_name", label: "Counterparty name" },
  { key: "party_b_address", label: "Counterparty address" },
  { key: "party_b_signatory", label: "Counterparty signatory's name" },
  { key: "party_b_signatory_title", label: "Counterparty signatory's title" },
  { key: "disclosing_party", label: "Disclosing party name" },
  { key: "receiving_party", label: "Receiving party name" },
  { key: "term_period", label: "Agreement term, in words" },
  { key: "term_years", label: "Agreement term, in years" },
  { key: "confidentiality_period", label: "Confidentiality period, in words" },
  { key: "confidentiality_years", label: "Confidentiality period, in years" },
  { key: "governing_law", label: "Governing law" },
  { key: "jurisdiction", label: "Courts with jurisdiction" },
];

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const NUMBER_WORDS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
  "twenty",
];

function clean(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

/** "2026-12-18" -> "18 December 2026", read as a calendar date (no timezone shift). */
function formatEffectiveDate(value: unknown): string {
  const raw = clean(value);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!match) return raw;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return raw;
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

function wholeYears(value: unknown, fallback: number): number {
  const parsed = Math.round(Number(value));
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : fallback;
}

/** 2 -> "two (2) years", 1 -> "one (1) year". */
function yearsInWords(years: number): string {
  const unit = years === 1 ? "year" : "years";
  const word = NUMBER_WORDS[years];
  return word ? `${word} (${years}) ${unit}` : `${years} ${unit}`;
}

function partyValues(prefix: string, party: Partial<INdaParty> | undefined): Record<string, string> {
  return {
    [`${prefix}_name`]: clean(party?.name),
    [`${prefix}_address`]: clean(party?.address),
    [`${prefix}_signatory`]: clean(party?.signatoryName),
    [`${prefix}_signatory_title`]: clean(party?.signatoryTitle),
  };
}

export function ndaPlaceholderValues(
  data: INdaTemplateData,
  kind: NdaTemplateKind
): Record<string, string> {
  const partyA = partyValues("party_a", data?.partyA);
  const partyB = partyValues("party_b", data?.partyB);
  const partyAName = partyA.party_a_name ?? "";
  const partyBName = partyB.party_b_name ?? "";
  const termYears = wholeYears(data?.termYears, 2);
  const confidentialityYears = wholeYears(data?.confidentialityYears, 3);

  // Mutual NDAs have no fixed discloser, so the roles simply follow A/B.
  const partyBDiscloses = kind === "one_way" && data?.disclosingParty === "partyB";

  return {
    ...partyA,
    ...partyB,
    effective_date: formatEffectiveDate(data?.effectiveDate),
    // The templates follow the purpose with "(the “Purpose”)", so a trailing
    // full stop would read as ". (the".
    purpose: clean(data?.purpose).replace(/[\s.;,:]+$/, ""),
    term_years: String(termYears),
    term_period: yearsInWords(termYears),
    confidentiality_years: String(confidentialityYears),
    confidentiality_period: yearsInWords(confidentialityYears),
    governing_law: clean(data?.governingLaw),
    jurisdiction: clean(data?.jurisdiction),
    disclosing_party: partyBDiscloses ? partyBName : partyAName,
    receiving_party: partyBDiscloses ? partyAName : partyBName,
  };
}

/** Replaces `{{key}}` / `{{ key }}`; unknown placeholders are left as written. */
export function renderNdaTemplateText(text: string, values: Record<string, string>): string {
  if (typeof text !== "string" || !text) return "";
  return text.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (match, rawKey: string) => {
    const key = rawKey.toLowerCase();
    return Object.prototype.hasOwnProperty.call(values, key) ? values[key]! : match;
  });
}

const list = (...lines: string[]) => lines.join("\n");
const paragraphs = (...blocks: string[]) => blocks.join("\n\n");

const REPRESENTATIVES_DEFINITION =
  "“Representatives” means a Party’s affiliates and its and their respective directors, officers, employees, professional advisers and consultants.";

const CONFIDENTIAL_INFORMATION_EXAMPLES =
  "It includes business plans, financial information, pricing, customer and supplier information, product designs and specifications, technical data, drawings, samples, know-how, software, source code and trade secrets, together with all notes, analyses and other materials prepared by the Receiving Party or its Representatives that contain or reflect such information.";

const EXCLUSIONS: INdaTemplateClause = {
  heading: "Exclusions",
  body: list(
    "Confidential Information does not include information that the Receiving Party can show by reasonable evidence:",
    "(a) is or becomes generally available to the public other than as a result of a breach of this Agreement;",
    "(b) was lawfully in its possession, free of any obligation of confidence, before it was disclosed by or on behalf of the Disclosing Party;",
    "(c) is lawfully received from a third party who is not under any obligation of confidence in respect of it; or",
    "(d) is independently developed by or for it without use of or reference to the Disclosing Party’s Confidential Information."
  ),
};

const OBLIGATIONS: INdaTemplateClause = {
  heading: "Obligations of the Receiving Party",
  body: list(
    "The Receiving Party shall:",
    "(a) use the Confidential Information solely for the Purpose;",
    "(b) keep the Confidential Information strictly confidential and not disclose it to any person except as permitted by this Agreement;",
    "(c) protect the Confidential Information using at least the same degree of care it uses to protect its own confidential information of a similar nature, and in any event no less than a reasonable degree of care;",
    "(d) not copy or reproduce the Confidential Information except as reasonably necessary for the Purpose;",
    "(e) not reverse engineer, decompile, disassemble or analyse the composition of any samples, prototypes, software or other materials provided by or on behalf of the Disclosing Party; and",
    "(f) notify the Disclosing Party promptly on becoming aware of any unauthorised use or disclosure of the Confidential Information, and cooperate reasonably with the Disclosing Party to limit its consequences."
  ),
};

const REPRESENTATIVES: INdaTemplateClause = {
  heading: "Disclosure to Representatives",
  body: "The Receiving Party may disclose Confidential Information to those of its Representatives who need to know it for the Purpose, provided that before disclosure it informs them of the confidential nature of the information and ensures that they are bound by obligations of confidentiality and restricted use no less protective than those in this Agreement. The Receiving Party is responsible for any act or omission of its Representatives that would be a breach of this Agreement if committed by the Receiving Party.",
};

const COMPELLED_DISCLOSURE: INdaTemplateClause = {
  heading: "Disclosure Required by Law",
  body: list(
    "If the Receiving Party or any of its Representatives is required by law, regulation, court order, or the rules of any governmental, regulatory or stock exchange authority to disclose any Confidential Information, it may do so, provided that, to the extent legally permitted, it:",
    "(a) gives the Disclosing Party prompt written notice of the requirement so that the Disclosing Party may seek a protective order or other appropriate remedy;",
    "(b) cooperates reasonably with the Disclosing Party, at the Disclosing Party’s expense, in any such effort; and",
    "(c) discloses only that part of the Confidential Information that it is legally required to disclose, and uses reasonable efforts to obtain confidential treatment for it."
  ),
};

const RETURN_OR_DESTRUCTION: INdaTemplateClause = {
  heading: "Return or Destruction",
  body: paragraphs(
    "Within ten (10) days of the Disclosing Party’s written request, and promptly on expiry or termination of this Agreement, the Receiving Party shall return or securely destroy all Confidential Information in its or its Representatives’ possession or control, including all copies, notes and extracts, and on request confirm in writing that it has done so.",
    "The Receiving Party may retain Confidential Information to the extent required by applicable law or regulation, or held in automatic electronic back-up systems that are not readily accessible in the ordinary course of business, provided that any retained information remains subject to this Agreement for as long as it is retained."
  ),
};

const NO_LICENCE: INdaTemplateClause = {
  heading: "No Licence and Ownership",
  body: "All Confidential Information remains the property of the Disclosing Party. Nothing in this Agreement grants the Receiving Party any licence, right, title or interest in or to any Confidential Information, or to any patent, copyright, trade mark, design, trade secret or other intellectual property right of the Disclosing Party, except the limited right to use the Confidential Information for the Purpose in accordance with this Agreement.",
};

const NO_WARRANTY: INdaTemplateClause = {
  heading: "No Warranty",
  body: "All Confidential Information is provided “as is”. The Disclosing Party makes no representation or warranty, express or implied, as to the accuracy, completeness or fitness for purpose of any Confidential Information, and has no liability to the Receiving Party arising from its use of the Confidential Information, except as may be expressly provided in a separate definitive written agreement between the Parties.",
};

const GOVERNING_LAW: INdaTemplateClause = {
  heading: "Governing Law and Jurisdiction",
  body: "This Agreement and any dispute or claim arising out of or in connection with it, its subject matter or its formation (including non-contractual disputes or claims) are governed by and shall be construed in accordance with the laws of {{governing_law}}. Subject to the right of either Party to seek interim or injunctive relief in any court of competent jurisdiction, the courts of {{jurisdiction}} have exclusive jurisdiction to settle any such dispute or claim.",
};

const NOTICES: INdaTemplateClause = {
  heading: "Notices",
  body: "Any notice under this Agreement must be in writing and may be delivered by hand, by courier or by email to the other Party at its address stated in this Agreement or the email address of its signatory, or to such other address as that Party notifies in writing. A notice sent by email is deemed received at the time of transmission, unless the sender receives an automated message that the email was not delivered.",
};

const ENTIRE_AGREEMENT: INdaTemplateClause = {
  heading: "Entire Agreement",
  body: "This Agreement constitutes the entire agreement between the Parties relating to its subject matter and supersedes all prior agreements, arrangements, understandings and communications between them, whether written or oral, relating to that subject matter.",
};

const AMENDMENT_AND_WAIVER: INdaTemplateClause = {
  heading: "Amendment and Waiver",
  body: "No amendment to this Agreement is effective unless it is in writing and signed by or on behalf of both Parties, which may be by electronic signature. No failure or delay by a Party in exercising any right or remedy under this Agreement operates as a waiver of it, and no single or partial exercise of any right or remedy prevents any further exercise of that or any other right or remedy.",
};

const SEVERABILITY: INdaTemplateClause = {
  heading: "Severability",
  body: "If any provision of this Agreement is held to be invalid, illegal or unenforceable, it shall be deemed modified to the minimum extent necessary to make it valid, legal and enforceable or, if that is not possible, deemed deleted, and the remaining provisions of this Agreement continue in full force and effect.",
};

const COUNTERPARTS: INdaTemplateClause = {
  heading: "Counterparts and Electronic Signatures",
  body: paragraphs(
    "This Agreement may be executed in any number of counterparts, each of which is an original and all of which together constitute one and the same agreement.",
    "The Parties agree that this Agreement may be executed by electronic signature, including through an electronic signature platform, and that an electronic signature is valid and binding on the signing Party and has the same legal force and effect as a handwritten signature. An executed copy of this Agreement delivered electronically, including in PDF form, is as effective as delivery of an original signed copy. Each person signing this Agreement represents that they are duly authorised to sign it on behalf of the Party for which they sign."
  ),
};

const CLOSING =
  "IN WITNESS WHEREOF, the Parties have caused this Agreement to be executed by their duly authorised representatives as of the Effective Date.";

const MUTUAL_CONTENT: INdaTemplateContent = {
  title: "Mutual Non-Disclosure Agreement",
  preamble: paragraphs(
    "This Mutual Non-Disclosure Agreement (this “Agreement”) is entered into on {{effective_date}} (the “Effective Date”) between {{party_a_name}} and {{party_b_name}} (each a “Party” and together the “Parties”).",
    "The Parties wish to exchange certain confidential information for the following purpose: {{purpose}} (the “Purpose”). In consideration of the mutual disclosures and undertakings in this Agreement, the Parties agree as follows."
  ),
  clauses: [
    {
      heading: "Confidential Information",
      body: paragraphs(
        "“Confidential Information” means all information, in any form or medium, whether written, oral, electronic, visual or otherwise, that is disclosed or made available, directly or indirectly, by or on behalf of one Party (the “Disclosing Party”) to the other Party (the “Receiving Party”) or its Representatives, whether before, on or after the Effective Date, in connection with the Purpose, and that is marked or identified as confidential or that a reasonable person would understand to be confidential given its nature and the circumstances of its disclosure. " +
          CONFIDENTIAL_INFORMATION_EXAMPLES,
        "The fact that the Parties are in discussions, and the status and terms of those discussions, are Confidential Information of each Party.",
        REPRESENTATIVES_DEFINITION
      ),
    },
    EXCLUSIONS,
    OBLIGATIONS,
    REPRESENTATIVES,
    COMPELLED_DISCLOSURE,
    RETURN_OR_DESTRUCTION,
    NO_LICENCE,
    NO_WARRANTY,
    {
      heading: "No Obligation to Proceed",
      body: "This Agreement does not oblige either Party to disclose any particular information, to continue discussions, or to enter into any further agreement or transaction. Either Party may end discussions at any time and for any reason. Nothing in this Agreement creates any partnership, joint venture, agency or employment relationship between the Parties.",
    },
    {
      heading: "Term and Survival",
      body: paragraphs(
        "This Agreement commences on the Effective Date and continues for a period of {{term_period}}, unless terminated earlier by either Party giving the other not less than thirty (30) days’ written notice. Expiry or termination ends the Parties’ ability to make further disclosures under this Agreement but does not affect any rights or remedies accrued before that date.",
        "Each Party’s obligations in respect of Confidential Information disclosed before expiry or termination continue for {{confidentiality_period}} after the date of expiry or termination, except that obligations relating to any Confidential Information that constitutes a trade secret under applicable law continue for as long as it remains a trade secret. Any other provision of this Agreement that by its nature is intended to survive expiry or termination also survives."
      ),
    },
    {
      heading: "Remedies",
      body: "Each Party acknowledges that any unauthorised use or disclosure of the other Party’s Confidential Information may cause irreparable harm for which damages alone would not be an adequate remedy. Accordingly, without prejudice to any other rights or remedies it may have, the Disclosing Party is entitled to seek injunctive relief, specific performance and other equitable relief for any actual or threatened breach of this Agreement, without the need to prove actual damage.",
    },
    GOVERNING_LAW,
    NOTICES,
    ENTIRE_AGREEMENT,
    AMENDMENT_AND_WAIVER,
    SEVERABILITY,
    {
      heading: "Assignment",
      body: "Neither Party may assign, transfer or otherwise deal with any of its rights or obligations under this Agreement without the prior written consent of the other Party, except to a successor to all or substantially all of the business to which this Agreement relates that agrees in writing to be bound by this Agreement. This Agreement binds and benefits the Parties and their respective successors and permitted assigns.",
    },
    COUNTERPARTS,
  ],
  closing: CLOSING,
};

const ONE_WAY_CONTENT: INdaTemplateContent = {
  title: "Non-Disclosure Agreement",
  preamble: paragraphs(
    "This Non-Disclosure Agreement (this “Agreement”) is entered into on {{effective_date}} (the “Effective Date”) between {{disclosing_party}} (the “Disclosing Party”) and {{receiving_party}} (the “Receiving Party”), each a “Party” and together the “Parties”.",
    "The Disclosing Party intends to make certain confidential information available to the Receiving Party for the following purpose: {{purpose}} (the “Purpose”). In consideration of the Disclosing Party doing so, the Parties agree as follows."
  ),
  clauses: [
    {
      heading: "Confidential Information",
      body: paragraphs(
        "“Confidential Information” means all information, in any form or medium, whether written, oral, electronic, visual or otherwise, that is disclosed or made available, directly or indirectly, by or on behalf of the Disclosing Party or its affiliates to the Receiving Party or its Representatives, whether before, on or after the Effective Date, in connection with the Purpose, and that is marked or identified as confidential or that a reasonable person would understand to be confidential given its nature and the circumstances of its disclosure. " +
          CONFIDENTIAL_INFORMATION_EXAMPLES,
        "The fact that the Parties are in discussions, and the status and terms of those discussions, are also Confidential Information.",
        REPRESENTATIVES_DEFINITION
      ),
    },
    EXCLUSIONS,
    OBLIGATIONS,
    REPRESENTATIVES,
    COMPELLED_DISCLOSURE,
    RETURN_OR_DESTRUCTION,
    NO_LICENCE,
    NO_WARRANTY,
    {
      heading: "No Obligation to Proceed",
      body: "This Agreement does not oblige the Disclosing Party to disclose any particular information, or either Party to continue discussions or to enter into any further agreement or transaction. Either Party may end discussions at any time and for any reason. Nothing in this Agreement creates any partnership, joint venture, agency or employment relationship between the Parties.",
    },
    {
      heading: "Term and Survival",
      body: paragraphs(
        "This Agreement commences on the Effective Date and continues for a period of {{term_period}}, unless terminated earlier by either Party giving the other not less than thirty (30) days’ written notice. Expiry or termination does not affect any rights or remedies accrued before that date.",
        "The Receiving Party’s obligations in respect of Confidential Information disclosed before expiry or termination continue for {{confidentiality_period}} after the date of expiry or termination, except that obligations relating to any Confidential Information that constitutes a trade secret under applicable law continue for as long as it remains a trade secret. Any other provision of this Agreement that by its nature is intended to survive expiry or termination also survives."
      ),
    },
    {
      heading: "Remedies",
      body: "The Receiving Party acknowledges that any unauthorised use or disclosure of the Confidential Information may cause the Disclosing Party irreparable harm for which damages alone would not be an adequate remedy. Accordingly, without prejudice to any other rights or remedies it may have, the Disclosing Party is entitled to seek injunctive relief, specific performance and other equitable relief for any actual or threatened breach of this Agreement, without the need to prove actual damage.",
    },
    GOVERNING_LAW,
    NOTICES,
    ENTIRE_AGREEMENT,
    AMENDMENT_AND_WAIVER,
    SEVERABILITY,
    {
      heading: "Assignment",
      body: "The Receiving Party may not assign, transfer or otherwise deal with any of its rights or obligations under this Agreement without the prior written consent of the Disclosing Party. The Disclosing Party may assign its rights under this Agreement to any of its affiliates or to a successor to all or substantially all of the business to which this Agreement relates. This Agreement binds and benefits the Parties and their respective successors and permitted assigns.",
    },
    COUNTERPARTS,
  ],
  closing: CLOSING,
};

export const BUILTIN_NDA_TEMPLATES: BuiltinNdaTemplate[] = [
  {
    id: "builtin:mutual",
    name: "Mutual NDA",
    description:
      "Both parties share and protect each other's confidential information. Suits partnerships, joint evaluations and supplier discussions.",
    kind: "mutual",
    content: MUTUAL_CONTENT,
  },
  {
    id: "builtin:one_way",
    name: "One-Way NDA",
    description:
      "One party discloses and the other keeps it confidential. Suits sharing pricing, drawings or plans with a prospective vendor or customer.",
    kind: "one_way",
    content: ONE_WAY_CONTENT,
  },
];

export function getBuiltinNdaTemplate(id: string): BuiltinNdaTemplate | null {
  return BUILTIN_NDA_TEMPLATES.find((template) => template.id === id) ?? null;
}
