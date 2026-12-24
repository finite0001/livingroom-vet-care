import assert from "node:assert/strict";
import test from "node:test";
import { appendToDraft, blanksMessage, fillTemplate, unfilledBlanks } from "../../src/hub/features/communications/message-template.ts";

const template = "Hi {{client_name}}, this is a reminder that {{pet_name}} has a visit on {{date}}.";

test("fills only the client name and leaves other blanks visible", () => {
  assert.equal(fillTemplate(template, { clientFirstName: " Jamie " }), "Hi Jamie, this is a reminder that {{pet_name}} has a visit on {{date}}.");
  assert.equal(fillTemplate("{{ Client_Name }}", { clientFirstName: "$& Sam" }), "$& Sam");
  assert.equal(fillTemplate(template, { clientFirstName: "" }), template);
});

test("a template is added below typed text, never over it", () => {
  assert.equal(appendToDraft("Typed first ", "Template"), "Typed first\n\nTemplate");
  assert.equal(appendToDraft("  ", "Template"), "Template");
});

test("names every unfilled blank once", () => {
  assert.equal(blanksMessage("About {{pet_name}}", "{{pet_name}} on {{date}}"), "Fill in {{pet_name}} and {{date}} before sending.");
  assert.equal(blanksMessage("{{a}} {{b}} {{c}}"), "Fill in {{a}}, {{b}} and {{c}} before sending.");
  assert.equal(blanksMessage("Luna is due Friday."), null);
  assert.deepEqual(unfilledBlanks("{{}} {{ x }}"), ["{{}}", "{{ x }}"]);
});
