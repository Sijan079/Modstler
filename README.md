# Modstler

<p align="center">
  <img src="public/app-icon.png" alt="Modstler icon" width="88" />
</p>

<p align="center">
  <strong>Know what's in your Minecraft pack. Fix problems. Make changes with confidence.</strong>
</p>

Modpacks grow messy fast. A folder full of JARs makes it hard to tell what depends on what, which files need updates, or what might break if you remove something. Modstler gives you one place to understand and maintain the packs you already play.

## Your pack, explained

- **Wondering what a mod needs?** Scan your instance to see installed mods, their declared relationships, and missing or conflicting dependencies. Add relationships yourself when a mod does not declare them.
- **Worried an update will break things?** Check for compatible updates, review the changes together, and follow progress while Modstler works in the background.
- **Trying to diagnose a crash?** Inspect pack health findings and analyze a crash report or log for leads tied to your installed mods. Copy a finding when you need to share it.
- **Cleaning out an old pack?** Mark unwanted mods, preview what removal affects, and delete selections together. Manage resource packs, shader packs, and datapacks from the same app.
- **Want a safe copy before experimenting?** Duplicate an instance with its contents, or export a ZIP with the parts you choose.

Modstler also lets you organize mods with colored categories, edit config files with automatic saving, copy content between instances, and keep an eye on scans and file changes in the Workers page. Background work continues as you move around the app.

## Get started

1. See [GitHub Releases](../../releases) for available Windows installers.
2. Add or import an existing Minecraft instance and select its game folder.
3. Scan the instance to inventory its mods and other pack files. Open Pack Health, Relationships, Updates, or Logs when you want to investigate something specific.

Modstler works with your existing instance folders. Your mods, worlds, configs, and packs stay in the locations you choose; Modstler keeps its settings, scan results, and diagnostic history locally.

## What the results mean

Modstler shows what it can find in files and available provider data. A clean health check cannot guarantee that Minecraft will launch, and a crash lead is a place to investigate rather than a confirmed cause. Review suggested changes before applying them, especially when they affect dependencies or worlds.

Modstler manages pack contents; it does not launch Minecraft or manage accounts. See the [product scope](docs/PRODUCT.md) for details.

## Development

Run `npm ci`, then `npm run tauri dev` to start the app. `npm test` runs the frontend tests and the Rust tests; `npm run test:health` and `npm run test:rust` run each suite on its own. See [CLAUDE.md](CLAUDE.md) for the project layout and conventions.
