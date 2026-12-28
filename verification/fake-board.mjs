import { land } from '../scripts/set-landed.mjs';
// A fake of the board for the set-landed tests: keeps each issue's state, kind and parent, and each card's Status, so a read sees what an earlier write left.
export const REPO = 'NXD-Solutions/Scratch';
export const OTHER = 'NXD-Solutions/Other';
export const OPT = { landed: 'opt-landed', done: 'opt-done', review: 'opt-review', backlog: 'opt-backlog', progress: 'opt-progress', ready: 'opt-ready' };
export const NAME = { 'opt-landed': 'Landed', 'opt-done': 'Done', 'opt-review': 'In review', 'opt-backlog': 'Backlog', 'opt-progress': 'In progress', 'opt-ready': 'Ready' };

// issues: { 'owner/repo#n': { type, state, parent?: 'owner/repo#m', status, on?: [project numbers] } }; one card per issue, on project 12, unless `on` names others. A card's Status is the issue's, the same on each.
// projects: { n: { closed, readme } } for a project that is not an open one with no README; a project given as `undefined` fields is one whose read did not come back.
export function fakeBoard(issues, projects = {}) {
  const project = (n) => ({ id: `P${n}`, number: n, closed: false, readme: null, ...projects[n] });
  const cards = (ref, i) => (i.on ?? [12]).map((n) => ({ id: `card:${ref}@${n}`, project: project(n), status: i.status ? { name: i.status } : null }));
  const state = structuredClone(issues);
  const closed = [];
  const writes = [];
  const above = (ref) => (ref ? { issueType: { name: state[ref].type }, parent: above(state[ref].parent) } : null);
  const kids = (ref) => Object.entries(state).filter(([, v]) => v.parent === ref).map(([r, v]) => ({ number: Number(r.split('#')[1]), state: v.state }));
  const view = (ref) => {
    const i = state[ref];
    if (!i) return null;
    const p = i.parent ? state[i.parent] : null;
    const k = kids(ref);
    return {
      number: Number(ref.split('#')[1]),
      state: i.state,
      issueType: { name: i.type },
      parent: p ? { number: Number(i.parent.split('#')[1]), repository: { nameWithOwner: i.parent.split('#')[0] }, issueType: { name: p.type }, parent: above(p.parent), subIssues: { nodes: kids(i.parent) } } : null,
      // The issues beneath it with their repository and card, for the stage restore of a candidate's merge (NXD-Solutions/dna#2432).
      subIssues: { nodes: Object.entries(state).filter(([, v]) => v.parent === ref).map(([r, v]) => ({ number: Number(r.split('#')[1]), state: v.state, stateReason: v.stateReason ?? null, issueType: { name: v.type }, labels: { nodes: (v.labels ?? []).map((name) => ({ name })) }, repository: { nameWithOwner: r.split('#')[0] }, projectItems: { nodes: cards(r, v) } })) },
      subIssuesSummary: { total: k.length, completed: k.filter((c) => c.state === 'CLOSED').length },
      projectItems: { nodes: cards(ref, i) },
    };
  };
  const gql = (query, vars) => {
    if (query.includes('mutation')) {
      const ref = vars.i.replace('card:', '').replace(/@\d+$/, '');
      writes.push({ ref, to: NAME[vars.o] });
      state[ref].status = NAME[vars.o];
      return { data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: vars.i } } } };
    }
    if (query.includes('issue(number')) return { data: { repository: { issue: view(`${vars.o}/${vars.r}#${vars.n}`) } } };
    return { data: { node: { field: { id: 'F12', options: Object.entries(NAME).map(([id, name]) => ({ id, name })) } } } };
  };
  const close = (ref) => { closed.push(ref); state[ref].state = 'CLOSED'; };
  return { gql, close, state, closed, writes };
}

export const quiet = () => ({ lines: [], errs: [], log(l) { this.lines.push(l); }, err(l) { this.errs.push(l); } });
export const go = (f, refs) => { const o = quiet(); const failed = land(refs, f.gql, (l) => o.log(l), (l) => o.err(l), f.close); return { failed, o }; };

export const REQUIREMENT = `${REPO}#99`;
export const FEATURE = `${REPO}#100`;
export const TASK = `${REPO}#101`;
export const board = (extra = {}) => ({
  [REQUIREMENT]: { type: 'Requirement', state: 'OPEN' },
  [FEATURE]: { type: 'Feature', state: 'OPEN', parent: REQUIREMENT, status: 'In progress' },
  [TASK]: { type: 'Task', state: 'OPEN', parent: FEATURE, status: 'In review' },
  ...extra,
});
