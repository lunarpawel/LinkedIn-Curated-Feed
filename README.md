# Curated Feed

A LinkedIn feed that shows only the people you choose. You pick people from your connections (or add anyone by their profile link) and switch on their **posts**, their **comments**, or both. When you press **Refresh**, the app opens those people's LinkedIn activity pages in a Chrome window on your computer, copies anything new, and shows it in a simple feed grouped by refresh.

Everything runs on your own computer. There's no server to host, no AI, no API keys and no browser extension.

## Read this first

- **It reads LinkedIn automatically, which LinkedIn's User Agreement doesn't allow.** LinkedIn can restrict accounts that do this. The app keeps a slow, human-like pace, but the risk is yours. Start with a short list of people.
- **People see your visits.** Every refresh opens each person's activity page as you. To stay anonymous, turn on LinkedIn's private mode: **Me › Settings & Privacy › Visibility › Profile viewing options › Private mode**.
- **Posts shared with "Connections only" are visible only to the person's connections.** If the LinkedIn account you use isn't connected to someone, you'll only see their public posts and comments.

## What you need

- **Windows** (tested). macOS and Linux should work but haven't been tested.
- **Node.js 20 or newer**
- **Google Chrome**
- **A LinkedIn account** to sign in with in the app's Chrome window
- **Optional: your LinkedIn connections export** (`Connections.csv`), to choose people from your connections. You can also add people one by one by pasting their profile link.

## Setup

1. **Install Node.js** (the LTS version) from [nodejs.org](https://nodejs.org), or:
   - Windows: `winget install OpenJS.NodeJS.LTS`
   - macOS: `brew install node`

   Close and reopen your terminal, then check with `node -v`.
   On Windows, if `npm` says scripts are disabled, run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once.

2. **Install the app.** In the app's folder, run:

   ```
   npm install
   ```

3. **Start the app:**

   ```
   npm start
   ```

   It opens `http://localhost:3210` in your browser. Keep the terminal open while you use it; press Ctrl+C to stop.

4. **Choose a Chrome profile.** The first time, the app opens on **Settings** and asks which Chrome profile to read LinkedIn in. Choose **Create a new profile** (recommended), and the app creates the folder and opens Chrome in it. Sign in to LinkedIn there.

   **Use a fresh profile for this and nothing else.** While this Chrome is open, programs on your computer can control it, so don't sign in to other accounts or add extensions there. See [Security](#security).

   You can also use a profile you already set up with its own folder: in that Chrome, open `chrome://version` and paste the **Profile Path**. Your main Chrome profile can't be used, because Chrome doesn't let other programs control it. You can change or remove the profile in Settings at any time. Removing it only stops the app using it: the folder stays on your computer.

5. **Add people.** Go to **People**:
   - **From your connections:** open **All connections › Upload connections** and choose `Connections.csv`. Get it from LinkedIn under **Settings & Privacy › Data privacy › Get a copy of your data › Pick and choose › Connections › Request archive**. LinkedIn emails you a link, usually within minutes but sometimes up to a day. Uploading a newer export later adds only the new people.
   - **Anyone else:** search for them, and if they're not found, paste their profile link in the form that appears.

   Switch on **Posts** and/or **Comments** for each person you want to follow. Pressing Enter in the search switches Posts for the top match.

6. **Refresh.** Go to **Feed** and press **Refresh**. The first refresh looks back 48 hours; later ones pick up what's new since the previous refresh. Expect around 15–20 seconds per page.

## Chrome and refreshes

- If the app's Chrome is open (started with **Open in Chrome** in Settings, `npm run chrome`, or a refresh), Refresh uses it, in a tab it closes afterwards.
- If it's closed, Refresh opens it and leaves it open for next time.
- If that profile was opened some other way, Refresh can't use it and asks you to close it first. To use your own shortcut instead, start Chrome with both of these options:

  ```
  --user-data-dir="<the profile folder>" --remote-debugging-port=0
  ```

## Settings

Defaults are in `config.js`. To change something only on your computer, create `config.local.json` next to it, for example:

```json
{
  "pauseBetweenPagesMs": [10000, 30000]
}
```

The Chrome profile is chosen in the app's Settings, not here. Useful settings: `chromePath` (if Chrome isn't found), `pauseBetweenPagesMs`, `firstRunHoursBack`, `refreshesShown`, `port`. Restart the app after changing them.

## Your data

Everything the app keeps is in the `data` folder: which Chrome profile to use, your people list, the feed, saved images, and copies of pages that failed to load (in `data/debug`, to help fix problems). It contains other people's names and posts, so don't share or publish it. Deleting the folder resets the app.

## Security

- **The app's Chrome is controllable by local programs while it's open.** This is how the app drives it. Websites can't take control of it, but any program running on your computer can, with full access to whatever is signed in there. That's why it should be a separate profile with only LinkedIn signed in. Close it when you don't need it.
- **The app itself only listens on your own computer** (`localhost`). It rejects requests from other websites, and its page runs only its own code.
- **Text from LinkedIn is shown as plain text**, and only web links are made clickable.
- **The only dependency is `playwright-core`**, pinned to an exact version.

## Tests

```
npm test
```
