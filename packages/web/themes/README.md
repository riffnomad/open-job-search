# Themes

How `ojs web` looks. Each theme is one CSS file in this folder. Add a file and the page offers it under **Appearance** in the sidebar, with no other change.

## Making one

1. Copy `warm.css` to a new name, like `harbour.css`. The file name is the theme's id: lower-case letters, digits and dashes.
2. Change the `name:` and `about:` lines in its first comment. They're what the page shows.
3. Change the values. Keep every token: a test fails if one is missing.
4. Run `bun test packages/web` and look at every page in light and dark.

## The rules

- **Set tokens, not rules.** The tokens are listed, with what each is for, in [`src/themes.ts`](../src/themes.ts). The page's own styles use nothing else, so a theme that sets them all looks finished everywhere, including on pages added later.
- **One file covers light and dark.** Write each colour as `light-dark(light, dark)`. The page picks the light or dark value from the person's choice, or their system's.
- **Contrast.** WCAG 2.2 AA in both modes: text at least 4.5:1 on what it sits on, control borders and the focus ring at least 3:1. Note the ratios in comments, as `warm.css` does.
- **Nothing from elsewhere.** No web fonts, images or `@import` from other sites: the page's security policy blocks them, and the page works offline. Use font stacks of fonts people already have.
- **Extra rules are allowed, sparingly.** A theme may add a rule after its tokens (say, a heavier heading weight) if a token can't say it. Prefer asking for a new token.
