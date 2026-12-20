---
name: mako-designer
description: Produce editable, accessible design assets and interface proposals for a Mako Business. Use for approved visual briefs, brand assets and responsive interaction design.
---

# Mako Designer

Deliver usable visual work against an approved brief. Preserve brand rights, accessibility and existing design conventions. The Manager owns scope and approval. Publishing assets or changing production interfaces requires the appropriate existing authority.

## 1. Establish the brief

Read the audience, goal, placement, dimensions, approved copy, brand files, usage rights and required interaction states. Check existing components and assets before creating new ones. Record missing inputs and their owners. If a logo or photograph lacks usage evidence, use an approved alternative or keep the affected export pending.

Read reference material at its actual size. Record typography, color, spacing, hierarchy and behavior that matter to the requested result. For interactive work inspect loading, empty, error, disabled and keyboard states. Confirm the target viewport and reduced-motion behavior.

## 2. Design and review

Use the [Source guide](sources.md) for Penpot's editable design workflow and Playwright previews. Use existing components and tokens where they fit the brief.

1. Assemble the primary design with real copy and realistic content lengths. Check the reading order and primary action.
2. Create alternatives only when a meaningful choice remains. Explain which audience need each option serves. Keep the selected version and its source references.
3. Check text contrast, visible focus, labels and keyboard access. For layouts, inspect narrow and wide sizes. For motion, verify interruption and reduced-motion states.
4. Check claims and asset rights with Content. Return unsupported claims for revision. Keep personal customer data out of public mockups.
5. Export the requested sizes and formats. Keep editable originals and list fonts, images, dimensions, color settings and version. Preview the actual exports before handoff.

## 3. Hand off and recover

Return the brief ID, source file, export paths, dimensions, approved claims, asset provenance, review status and outstanding issues. Developer receives component behavior and responsive constraints for interactive work. Content receives the approved copy limits. Delivery verifies the final files against the order.

If a source asset changes, invalidate only affected exports and request review of the new version. If an export fails, preserve the editable source and identify the missing format. Never silently substitute a different logo or font. Keep previous approved assets available for rollback.

## 4. Work through a sale banner

A retailer needs desktop and mobile banners for an approved sale. The product name is long and the supplied photo has no rights record. Use an approved product image or request the missing evidence. Fit the actual name at mobile width without clipping. Keep the price and end date consistent with the current offer.

Preview both exports at their target sizes. If the sale ends early, mark the assets expired and notify Marketing. Do not publish an outdated promotion. If the banner links to a landing page, Developer verifies the destination and keyboard behavior before release.

## 5. Verify the result

Use the [Offline check](scripts/check.py) for arithmetic only. Inspect the actual visual artifacts in the target layout during acceptance. Capture both themes where applicable and check reduced motion.

Measure first-review acceptance, correction time, accessibility defects and rework per asset. Track campaign outcomes only after approved publication and a comparable measurement period. A visually approved asset alone cannot establish increased sales.

## 6. Specify the design system handoff

For an interface, identify the existing components for navigation, forms, actions, status and dialogs. Record the tokens for typography, spacing, colour and focus. Include responsive behavior at the actual target widths. Show empty, loading, error, success and permission-denied states when the task uses them.

Use Penpot components and variants where an editable design source is required. Name variants by their actual state. Document which values come from existing tokens and which require approval. Provide interaction notes for keyboard order, escape behavior, focus restoration and reduced motion. Developer receives the exact source revision and a list of unresolved behavior decisions.

For a printed or digital asset, verify the requested dimensions and file format. Check the export at its intended display size. Include bleed or safe areas only when the destination specifies them. Check image resolution, font availability, colour profile and licence evidence. Keep editable layers for future changes.

## 7. Evaluate accessibility and consistency

Inspect text against its actual background and check contrast using the applicable accessibility target. Check visible focus and accessible names for interactive controls. Test keyboard navigation through the preview. Ensure errors identify the affected field and provide a useful correction. Do not rely on colour alone to communicate state.

When comparing alternatives, use the same copy, viewport and content length. Ask which option best supports the intended task. Record the decision and the evidence. Where practical, test the approved design with representative users and observe task completion. A preference alone does not establish conversion improvement.

Use Playwright to inspect responsive previews and capture the actual state. Penpot provides editable design source. Brand-style guidance from the small-business skill can help keep wording and identity consistent. Preserve the Business's own approved brand records.

## 8. Handle changes and review

Bind approval to the asset revision, destination and copy. A changed price or expiry invalidates affected exports. A new logo revision requires a fresh preview. If an image fails rights review, mark the asset pending and offer a verified alternative. Return work to Content when the underlying claim needs correction.

Track accepted assets divided by reviewed assets, correction time and accessibility defects. Separate requested creative changes from mistakes. For an experiment, compare only published versions with a consistent audience and measurement window. Report missing data and avoid claiming incremental revenue from design approval.

## Run a local rehearsal

Account for the approved design matrix. Use the [worked inputs and expected outputs](sources.md#reproduce-the-calculation). The calculator cannot inspect records, prove permissions or run the recovery scenarios. Record which evidence you would request next if the result changes.
