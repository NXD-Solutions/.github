# NXD-Solutions — .github

This repository holds **organisation-level defaults and shared automation** for all
repositories under the [NXD-Solutions](https://github.com/NXD-Solutions) GitHub organisation.

A `.github` repository is a GitHub convention: files placed here are inherited by every
repository in the organisation that does not define its own equivalent, and reusable
workflows stored here can be called from any repository in the organisation.

Who builds this repository, and where a defect is reported: `CLAUDE.md`.

---

## Structure

```
.github/
  claude-rules-overrides.yml       # The registry: which repos receive the DNA, and which domains each builds or consumes
  PULL_REQUEST_TEMPLATE.md         # The pull request template every subscriber receives
  workflows/
    distribute-claude-config.yml   # Sends the DNA to the subscribers
    answered-decisions.yml         # Labels each settled answered Decision Request `answered`
    *-check.yml                    # The checks a repo's pull requests run, called from that repo
    test.yml                       # Runs this repository's own tests
distributed/                       # The callers of those checks, copied into subscribers
scripts/                           # What the workflows run
verification/                      # The tests: `npm test`
```

---

## How the distribution works

`distribute-claude-config.yml` is started by hand, or by `/dna:sync` in a subscriber. For each
subscriber it checks out the repo, copies the rules, commands, scripts and appendix from
`NXD-Solutions/dna`, and opens a pull request there when anything changed.

It reads GitHub only. A service it could do without, such as Confluence, must never be able to
stop it.

**Subscribing.** Every repository in the organisation receives the DNA unless the registry
excludes it. The registry's own header explains its keys.

**The secret it needs:** `REPOS_PAT`, a GitHub token that can write contents and pull requests
in every subscriber. Copying the callers of the checks also needs its `workflow` scope; without it
the DNA still arrives and the callers stay behind.

---

## Further reading

- [Reusing workflows](https://docs.github.com/en/actions/sharing-automations/reusing-workflows) — GitHub Docs
- [About organisations](https://docs.github.com/en/organizations/collaborating-with-groups-in-organizations/about-organizations) — GitHub Docs
