# Issue tracker: GitHub Issues

Track issues and product requirements in
[judahrumende/Mako](https://github.com/judahrumende/Mako/issues).
Use `--repo judahrumende/Mako` with `gh issue` commands because the
checkout also has an upstream remote.

Before starting a feature, bug fix, or other tracked task, find or create
its GitHub issue. File newly discovered bugs and follow-up tasks there too.

## Publish a ticket

1. Search existing issues, including closed issues, before creating a ticket:
   `gh issue list --repo judahrumende/Mako --state all --search "<topic>"`.
2. Create the issue with `gh issue create --repo judahrumende/Mako`.
   Include the problem, intended outcome, and verifiable acceptance criteria.
   Use a relevant label, such as `bug`, `enhancement`, or `documentation`.
3. Create a PRD as a parent issue with a `PRD:` title. Attach implementation
   tickets as native sub-issues. Record prerequisites with GitHub's native
   blocking dependencies.
4. Reference the resulting issue number or URL in subsequent work.

To link a sub-issue or dependency from the CLI, get the related issue's
numeric database ID with `gh api repos/judahrumende/Mako/issues/<number> --jq .id`.
Use that ID in the appropriate command:

```sh
gh api repos/judahrumende/Mako/issues/<parent-number>/sub_issues \
  -X POST -F sub_issue_id=<child-id>
gh api repos/judahrumende/Mako/issues/<blocked-number>/dependencies/blocked_by \
  -X POST -F issue_id=<blocking-id>
```

## Work on a ticket

- Fetch the current state and requirements with
  `gh issue view <number> --repo judahrumende/Mako --comments`.
- Claim an open, unblocked issue by commenting that work has started.
  Record progress, decisions, and blockers as GitHub comments.
- Link commits and pull requests to their issue numbers. Use `Closes #<number>`
  in a pull request that completes the issue, or the issue URL when
  committing directly to `main`.
- Once acceptance criteria are verified, comment with evidence and close
  with `gh issue close <number> --repo judahrumende/Mako --reason completed`.
  Leave incomplete work open and record its blocker.

## Wayfinding

- Use a parent issue for the map, with Notes, Decisions-so-far, and Fog
  sections.
- Create a native sub-issue for each research, prototype, grilling, or task
  ticket. Record the type in its body.
- Select the first open, unblocked, unclaimed sub-issue. Comment to claim it.
- Resolve a sub-issue by recording its answer and verification, closing it,
  and linking the decision in the parent issue.

## Historical records

The 20 delegated-workspace tickets and their specification were migrated
to [PRD #1](https://github.com/judahrumende/Mako/issues/1) and its sub-issues.
The original `.scratch/` files remain as archival evidence. Use GitHub for
new issues and updates to migrated tickets; do not maintain a second tracker
in local Markdown.
