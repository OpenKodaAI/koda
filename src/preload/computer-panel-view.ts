import type { Approval, ApprovalAnswer } from '@koda/contracts/entities/approval';

/** A key of the words with its parameters. Main translates it. */
export interface Wanted {
  key: string;
  params?: Record<string, string>;
}

export interface PanelViewDeps {
  root: HTMLElement;
  words(wanted: Wanted[]): Promise<(string | null)[]>;
  approval(id: string): Promise<Approval>;
  answer(id: string, answer: ApprovalAnswer, clickAt: number): Promise<unknown>;
  /** Height in CSS pixels. Zero: nothing to show. */
  height(px: number): void;
  now(): { epoch: number; monotonic: number };
}

const FIRST = new Set<ApprovalAnswer>(['allow-once', 'continue', 'happened']);

/** The keys of one approval, in the order they are drawn. */
function wantedOf(approval: Approval, agent: string) {
  const { kind, target, details } = approval;
  const listed = details.rows.some(({ value }) => value === target);
  return {
    title: { key: `pending.approval.${kind}`, params: { tool: approval.toolName ?? '' } },
    agent: { key: 'computer.desktop.approval_title', params: { agent } },
    lines: [
      ...(target && !listed
        ? [
            {
              key: `pending.target.${kind === 'egress' ? 'egress' : 'default'}`,
              params: { target },
            },
          ]
        : []),
      ...approval.reasonCodes.map((code) => ({ key: `guardrails.reason.${code}` })),
    ] as Wanted[],
    rows: details.rows.map(({ labelKey }) => ({ key: labelKey })),
    options: approval.options
      .filter((option) => option !== 'always-allow' || approval.alwaysOffered)
      .map((option) => ({ option, key: `pending.option.${option}` })),
  };
}

/** Draws the approvals of a desktop session. Everything becomes text, never markup. */
export function createPanelView(deps: PanelViewDeps) {
  const { root } = deps;
  const doc = root.ownerDocument;
  let ids: string[] = [];
  let agent = '';
  /** Only the last drawing may touch the page. */
  let turn = 0;

  function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
    const element = doc.createElement(tag);
    element.textContent = text;
    return element;
  }

  /** With the border, or the page would scroll by its width. */
  const measure = () => {
    const border = root.offsetHeight - root.clientHeight;
    deps.height(root.childElementCount === 0 ? 0 : root.scrollHeight + border);
  };

  function button(approval: Approval, option: ApprovalAnswer, label: string, bar: HTMLElement) {
    const element = node('button', label);
    element.type = 'button';
    element.dataset['answer'] = option;
    if (FIRST.has(option)) element.dataset['main'] = '';
    element.addEventListener('click', (event) => {
      // `detail` is 0 for a key and for a click that a script made. The panel takes the pointer.
      if (!event.isTrusted || event.detail < 1) return;
      const { epoch, monotonic } = deps.now();
      const clickAt = Math.round(epoch - (monotonic - event.timeStamp));
      void send(approval, option, clickAt, bar);
    });
    return element;
  }

  async function send(
    approval: Approval,
    option: ApprovalAnswer,
    clickAt: number,
    bar: HTMLElement,
  ): Promise<void> {
    const buttons = [...bar.querySelectorAll('button')];
    if (buttons.some(({ disabled }) => disabled)) return;
    for (const each of buttons) each.disabled = true;
    try {
      await deps.answer(approval.id, option, clickAt);
      ids = ids.filter((id) => id !== approval.id);
      await draw();
    } catch {
      const [text] = await deps
        .words([{ key: 'computer.desktop.approval_failed' }])
        .catch(() => [null]);
      root.querySelector('[role=alert]')?.remove();
      const alert = node('p', text ?? '');
      alert.setAttribute('role', 'alert');
      bar.before(alert);
      for (const each of buttons) each.disabled = false;
      measure();
    }
  }

  async function drawOne(approval: Approval): Promise<HTMLElement> {
    const wanted = wantedOf(approval, agent);
    const all: Wanted[] = [
      wanted.title,
      wanted.agent,
      ...wanted.lines,
      ...wanted.rows,
      ...wanted.options.map(({ key }) => ({ key })),
    ];
    const words = await deps.words(all);
    let at = 0;
    // A key that main does not know is not shown.
    const next = () => words[at++] ?? '';
    const main = doc.createElement('main');
    const title = node('h1', next());
    main.append(node('h2', next()), title);
    for (let i = 0; i < wanted.lines.length; i += 1) {
      const line = next();
      if (line) main.append(node('p', line));
    }
    const rows = doc.createElement('dl');
    for (const { value } of approval.details.rows)
      rows.append(node('dt', next()), node('dd', value));
    if (rows.childElementCount > 0) main.append(rows);
    const bar = doc.createElement('footer');
    bar.append(...wanted.options.map(({ option }) => button(approval, option, next(), bar)));
    main.append(bar);
    return main;
  }

  async function draw(): Promise<void> {
    turn += 1;
    const mine = turn;
    const loaded = await Promise.all(ids.map((id) => deps.approval(id).catch(() => undefined)));
    const pending = loaded.find((approval) => approval?.state === 'pending');
    const drawn = pending && (await drawOne(pending).catch(() => undefined));
    if (mine !== turn) return;
    root.replaceChildren(...(drawn ? [drawn] : []));
    measure();
  }

  return {
    show(next: { ids: string[]; agentName: string }): Promise<void> {
      ({ ids, agentName: agent } = next);
      return draw();
    },
    redraw: draw,
  };
}
