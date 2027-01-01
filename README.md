# Aisle Be Back

A shared grocery list for two people, made for iPhone.

**Open it:** https://alevyz.github.io/AisleBeBack/

## What each file does

| File | Purpose |
|---|---|
| `index.html` | The page's structure |
| `style.css` | Colors and layout (colors are at the top) |
| `app.js` | How the list works (the stores are at the top) |
| `config.js` | Firebase settings and Logo.dev key (both are safe to be public) |
| `manifest.webmanifest` | Name and icon for the Home Screen |
| `icon.svg`, `icon.png` | App icon: the original drawing and the version phones use |

The list (`items`), past grocery runs (`history`) and things not to buy (`nopes`) are stored in Firebase, not here. Only the accounts named in the Firebase rules can open it.

After changing `style.css`, `app.js` or `config.js`, raise the `?v=` numbers in `index.html` and `app.js` so phones load the new version.

Product types, and the words used to guess them, are in `types.js`.
