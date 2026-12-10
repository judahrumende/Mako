# Workspace assets

| Files | Use |
|---|---|
| `geist-variable.woff2` | Default workspace type, weights 100 through 900. `styles/assets.css` loads it as Geist. |
| `phosphor.woff2` | Interface glyphs. `styles/assets.css` maps the glyphs used by the package. |
| `coral.png`, `scout.png`, `review.png`, `ledger.png`, `brief.png`, `docs.png` | Original 76 by 76 px bot artwork. Render at 36 CSS px for compact rows. |
| `claude.png`, `codex.png` | 48 px raster runner marks from the Orca public example. Render at 12 to 16 CSS px. |
| `OFL-Geist.txt`, `LICENSE-Phosphor.txt` | Licenses for the font assets |

Use existing saved avatars when the app has them. For a generic avatar, use initials from the saved display name in the tinted avatar block. Treat the image as decorative when the same row already names the agent. Give a runner mark an accessible identity when the row lacks a visible provider name.

Use the provider marks to identify Claude Code and Codex. The font and mark shapes are sourced from the public reference. [Orca Bots](https://orca.dev/bots) · [Geist](https://vercel.com/font)
