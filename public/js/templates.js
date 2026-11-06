// Reusable text templates for comments, e-mails and messages: fill in, copy, and draft with the local AI.

import { h, modal, toast } from './util.js';
import { store } from './store.js';
import { TEMPLATE_CATEGORIES, newItem, itemTitle } from './model.js';
import { runJson, contextOptions, reportAiError } from './llm.js';
import { findPlaceholders, fillPlaceholders, mailtoUrl } from './placeholders.js';
import { strikeable } from './strike.js';

async function copy(text, message) {
  try {
    await navigator.clipboard.writeText(text);
    toast(message);
    return true;
  } catch (err) {
    toast(`Could not copy: ${err.message}`, { error: true });
    return false;
  }
}

const categoryOptions = (selected) => Object.entries(TEMPLATE_CATEGORIES).map(([k, c]) => h('option', { value: k, selected: k === selected }, `${c.icon} ${c.label}`));

// ---- using a template ------------------------------------------------------------------------

export function useTemplate(item) {
  const isEmail = item.category === 'email';
  const subject = isEmail ? item.subject ?? '' : '';
  const body = item.body ?? '';
  const values = Object.create(null); // placeholder names are free text, e.g. {{__proto__}}
  const filled = () => ({ subject: fillPlaceholders(subject, values), body: fillPlaceholders(body, values) });

  const subjectPreview = h('div', { class: 'template-subject' });
  const bodyPreview = h('pre', { class: 'text-preview template-preview' });
  const update = () => {
    const now = filled();
    subjectPreview.textContent = now.subject;
    bodyPreview.textContent = now.body || 'This template is empty.';
  };
  const inputs = findPlaceholders(subject, body).map((name) => h('div', { class: 'field' }, h('label', {}, name),
    h('input', { class: 'input', oninput: (e) => { values[name] = e.target.value; update(); } })));
  update();

  modal({
    title: itemTitle(item),
    wide: true,
    body: h('div', { class: 'stack' }, inputs, subject && subjectPreview, bodyPreview),
    actions: [
      { label: 'Edit template', onClick: (close) => { close(); location.hash = `#/item/${item.id}`; } },
      isEmail && { label: 'Open in mail app', onClick: () => h('a', { href: mailtoUrl(filled()), target: '_blank', rel: 'noopener' }).click() },
      subject && { label: 'Copy subject', onClick: () => copy(filled().subject, 'Subject copied') },
      { label: 'Copy', primary: true, onClick: async (close) => { if (await copy(filled().body, 'Copied. Paste it wherever you need it.')) close(); } },
    ].filter(Boolean),
  });
}

// ---- drafting with the local AI --------------------------------------------------------------

function draftPrompt({ request, category, current }) {
  const kind = TEMPLATE_CATEGORIES[category]?.label.toLowerCase() ?? 'text';
  const hasDraft = current.body.trim();
  return `${hasDraft ? 'Improve this reusable template' : 'Write a reusable template'} (type: ${kind}) as the user asks below.
Use {{double_braces}} placeholders for everything that changes each time it is used, such as names, dates, IDs and links.
Never invent facts, names, numbers or links. Write in the language of the user's request unless they ask for another. Use plain text with line breaks.
Return {"title":"short name for the template, max 6 words","subject":"subject line, only for an e-mail, otherwise empty","body":"the template text"}.

User's request: ${request}${hasDraft ? `\n\nCurrent template:\nSubject: ${current.subject}\n${current.body}` : ''}`;
}

// Works on an existing template when `item` is given; otherwise creates a new one on save. Nothing changes until the user saves.
export function generateTemplate({ item = null, onApply } = {}) {
  askForRequest('');

  function askForRequest(initial) {
    const request = h('textarea', { class: 'input template-request', rows: 4, placeholder: item?.body?.trim()
      ? 'How should it change? e.g. shorter and more formal'
      : 'What is it for? e.g. a polite reply asking a customer for steps to reproduce a bug' });
    request.value = initial;
    const category = h('select', { class: 'select' }, categoryOptions(item?.category ?? 'other'));
    modal({
      title: item?.body?.trim() ? '✨ Improve template' : '✨ Generate template',
      body: h('div', { class: 'stack' },
        h('div', { class: 'field' }, h('label', {}, 'Describe what you need'), request),
        h('div', { class: 'field' }, h('label', {}, 'Type'), category),
        h('p', { class: 'muted small' }, 'Written by your local AI. You review it before it is saved.')),
      actions: [{ label: 'Cancel' }, { label: 'Generate', primary: true, onClick: (close) => {
        if (!request.value.trim()) return request.focus();
        close();
        draft(request.value.trim(), category.value);
      } }],
    });
  }

  async function draft(request, category) {
    const current = { subject: item?.subject ?? '', body: item?.body ?? '' };
    const prompt = draftPrompt({ request, category, current });
    let result;
    try {
      result = await runJson('Drafting your template', prompt, { options: { temperature: 0.5, ...contextOptions(prompt) } });
    } catch (err) {
      if (err.name === 'AbortError') return;
      reportAiError(err);
      return askForRequest(request); // keep what they typed
    }
    if (typeof result.body !== 'string' || !result.body.trim()) {
      toast('The model returned an empty template. Try again or pick another model in Settings.', { error: true });
      return askForRequest(request);
    }
    review(request, category, result);
  }

  function review(request, category, result) {
    const title = h('input', { class: 'input', value: String(result.title ?? '') });
    const subject = h('input', { class: 'input', value: String(result.subject ?? '') });
    const body = strikeable(h('textarea', { class: 'input template-body', rows: 12 }));
    body.value = result.body;
    modal({
      title: 'Review the draft',
      wide: true,
      body: h('div', { class: 'stack' },
        h('div', { class: 'field' }, h('label', {}, 'Name'), title),
        category === 'email' && h('div', { class: 'field' }, h('label', {}, 'Subject'), subject),
        h('div', { class: 'field' }, h('label', {}, 'Template'), body)),
      actions: [
        { label: 'Cancel' },
        { label: 'Try again', onClick: (close) => { close(); askForRequest(request); } },
        { label: item ? 'Replace template' : 'Save template', primary: true, onClick: (close) => {
          const fields = { title: title.value.trim(), subject: category === 'email' ? subject.value.trim() : '', body: body.value, category };
          close();
          if (item) {
            if (item.title) delete fields.title; // a name the user already chose stays
            const previous = Object.fromEntries(Object.keys(fields).map((k) => [k, item[k]]));
            Object.assign(item, fields);
            store.save(item);
            onApply?.();
            toast('Template replaced', { action: 'Undo', onAction: () => { Object.assign(item, previous); store.save(item); onApply?.(); } });
          } else {
            const created = store.save(newItem('template', fields), { immediate: true });
            location.hash = `#/item/${created.id}`;
            toast('Template saved');
          }
        } },
      ],
    });
  }
}
