/**
 * Built-in page templates. Organization templates are stored in WikiTemplate;
 * these ship with the product and can't be edited or deleted.
 *
 * The HTML must stay within what `sanitizeWikiHtml` allows (it is sanitized
 * again when a page created from it is saved).
 */

export interface BuiltInWikiTemplate {
  id: string;
  name: string;
  description: string;
  icon: string;
  contentHtml: string;
}

const task = (text: string) =>
  `<li data-type="taskItem" data-checked="false"><label><input type="checkbox"><span></span></label><div><p>${text}</p></div></li>`;

const taskList = (...items: string[]) => `<ul data-type="taskList">${items.map(task).join("")}</ul>`;

const callout = (variant: "info" | "warning" | "success" | "danger", text: string) =>
  `<div data-type="callout" data-variant="${variant}"><p>${text}</p></div>`;

const table = (headers: string[], rows: string[][]) =>
  `<table><tbody><tr>${headers.map((h) => `<th><p>${h}</p></th>`).join("")}</tr>${rows
    .map((row) => `<tr>${row.map((cell) => `<td><p>${cell}</p></td>`).join("")}</tr>`)
    .join("")}</tbody></table>`;

export const BUILT_IN_WIKI_TEMPLATES: BuiltInWikiTemplate[] = [
  {
    id: "builtin:meeting-notes",
    name: "Meeting Notes",
    description: "Agenda, discussion, decisions and action items.",
    icon: "🗓️",
    contentHtml: [
      `<p><strong>Date:</strong> </p><p><strong>Attendees:</strong> </p>`,
      `<h2>Agenda</h2><ol><li><p></p></li></ol>`,
      `<h2>Discussion</h2><p></p>`,
      `<h2>Decisions</h2><ul><li><p></p></li></ul>`,
      `<h2>Action Items</h2>`,
      taskList("Owner — task — due date"),
    ].join(""),
  },
  {
    id: "builtin:sop",
    name: "Standard Operating Procedure",
    description: "A repeatable process with owners, steps and checks.",
    icon: "📋",
    contentHtml: [
      callout("info", "Who this is for and when to use it."),
      `<h2>Purpose</h2><p></p>`,
      `<h2>Scope</h2><p></p>`,
      `<h2>Roles</h2>`,
      table(["Role", "Responsibility"], [["", ""], ["", ""]]),
      `<h2>Procedure</h2><ol><li><p></p></li><li><p></p></li><li><p></p></li></ol>`,
      `<h2>Checklist</h2>`,
      taskList("", ""),
      `<h2>Related</h2><p></p>`,
    ].join(""),
  },
  {
    id: "builtin:project-brief",
    name: "Project Brief",
    description: "Goals, scope, timeline and stakeholders for a project.",
    icon: "🎯",
    contentHtml: [
      `<h2>Overview</h2><p></p>`,
      `<h2>Goals</h2><ul><li><p></p></li></ul>`,
      `<h2>Scope</h2><p><strong>In scope:</strong> </p><p><strong>Out of scope:</strong> </p>`,
      `<h2>Timeline</h2>`,
      table(["Milestone", "Owner", "Date"], [["", "", ""], ["", "", ""]]),
      `<h2>Stakeholders</h2><ul><li><p></p></li></ul>`,
      `<h2>Risks</h2>`,
      callout("warning", "List anything that could delay or derail the project."),
    ].join(""),
  },
  {
    id: "builtin:account-plan",
    name: "Customer Account Plan",
    description: "Context, contacts, opportunities and next steps for a customer.",
    icon: "🤝",
    contentHtml: [
      callout("info", "Type / and choose Customer to link the customer record, so this page shows up on it."),
      `<h2>Account Overview</h2><p></p>`,
      `<h2>Key Contacts</h2>`,
      table(["Name", "Role", "Notes"], [["", "", ""], ["", "", ""]]),
      `<h2>Current Products &amp; Services</h2><ul><li><p></p></li></ul>`,
      `<h2>Opportunities</h2><ul><li><p></p></li></ul>`,
      `<h2>Risks</h2><ul><li><p></p></li></ul>`,
      `<h2>Next Steps</h2>`,
      taskList(""),
    ].join(""),
  },
  {
    id: "builtin:decision-record",
    name: "Decision Record",
    description: "Capture a decision, the options considered and why.",
    icon: "⚖️",
    contentHtml: [
      `<p><strong>Status:</strong> Proposed</p><p><strong>Decided by:</strong> </p>`,
      `<h2>Context</h2><p></p>`,
      `<h2>Options Considered</h2><ol><li><p></p></li><li><p></p></li></ol>`,
      `<h2>Decision</h2>`,
      callout("success", ""),
      `<h2>Consequences</h2><p></p>`,
    ].join(""),
  },
  {
    id: "builtin:onboarding",
    name: "Onboarding Guide",
    description: "Everything a new teammate needs in their first weeks.",
    icon: "👋",
    contentHtml: [
      `<h2>Welcome</h2><p></p>`,
      `<h2>First Day</h2>`,
      taskList("Set up accounts", "Meet the team", "Read the handbook"),
      `<h2>First Week</h2>`,
      taskList("", ""),
      `<h2>Who to Ask</h2>`,
      table(["Topic", "Person"], [["", ""], ["", ""]]),
      `<h2>Useful Links</h2><ul><li><p></p></li></ul>`,
    ].join(""),
  },
];

export function findBuiltInTemplate(id: string): BuiltInWikiTemplate | null {
  return BUILT_IN_WIKI_TEMPLATES.find((template) => template.id === id) ?? null;
}
