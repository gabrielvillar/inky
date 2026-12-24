# Ink sketchbook

A full-screen drawing app for iPad and Apple Pencil, built on the Wet Ink engine by Alex Stapleton (MIT, `engine/LICENSE.txt`). Keep that licence file with the app.

There is nothing to build. `app/` is this app; `engine/` is copied from https://github.com/public/pen (December 2026) with two changes: `simulation/ink-snapshot.js` reads each texture by its own format, and `hand/pressing.js` holds two functions taken from `hand/pen-motion.js`.

## On the Home Screen (free, no Mac)

1. Create a GitHub repository and upload the contents of this folder.
2. In Settings > Pages, publish from the main branch.
3. Open the address in Safari on the iPad, then Share > Add to Home Screen.

It then runs full screen and works offline. Drawings stay on the iPad, inside that Home Screen app. Deleting the icon can delete them, so use Settings > Back up drawings first.

## As an iPad app (needs a Mac with Xcode)

Put the contents of this folder in `www/`, then:

    npm init -y
    npm install @capacitor/core @capacitor/cli @capacitor/ios
    npx cap init "Ink sketchbook" com.example.inksketchbook --web-dir www
    npx cap add ios
    npx cap open ios

Choose your team under Signing & Capabilities, connect the iPad and press Run. Change `com.example.inksketchbook` to an identifier of your own first.

## Where to change things

- Pens, inks and papers: `app/pens.js`
- Paint brushes: `app/brushes.js`
- Ink detail, screen sharpness and undo memory: `DETAIL` in `app/sheet.js`
- Palm rejection and gestures: `app/input.js`
