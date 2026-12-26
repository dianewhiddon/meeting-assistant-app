# Meeting Assistant

**A live meeting co-pilot in your browser. It transcribes the conversation, suggests short cues while you talk, and answers questions from your own Obsidian notes.**

Meeting Assistant runs locally on your computer as a small Node service with a browser interface. It captures meeting audio or your microphone, transcribes speech with OpenAI, and can coach discovery calls, coaching calls, general meetings, and program coaching sessions. Created by [Diane Whiddon](https://github.com/dianewhiddon); MIT licensed.

## What it does

- Transcribes computer audio and your microphone, a room or phone microphone, or typed notes.
- Shows a live cue when a moment in the conversation needs help, and stays quiet otherwise.
- Coaches a discovery call through rapport, discovery, playback, the ask, objection handling, and the next step, using the editable playbook in `coaching/discovery-close.md`.
- Answers questions you type or dictate with **Ask AI**, citing the Obsidian excerpts it used.
- Floats the cue, quick actions, and question box in an always-on-top window in Chrome or Edge.
- Saves timestamped transcripts and highlights as Markdown, or keeps a session in memory only.
- Includes **Try a sample**, a scripted run with no microphone, key, or external data transfer.
- Can run on a phone over trusted HTTPS on your private network, using the phone microphone.

## Requirements

- **Node.js 22 or newer**
- **Chrome or Edge** for computer audio capture
- **Your own OpenAI API key** for live transcription and suggestions. Provider charges and limits apply.
- An Obsidian vault is optional. Without one, the assistant works from the transcript alone.

## Start

1. Download or clone this repository.
2. On Windows, double-click **Start Meeting Assistant.cmd**. On any system, run `npm start` in the project folder. The app opens at `http://localhost:8764/`. Keep the terminal open while you use it.
3. Choose **Try a sample** to see a scripted session. For live use, paste your OpenAI API key under **Connection**. A pasted key lasts for the server process. You can also set `OPENAI_API_KEY` before starting.
4. Select **Discovery call**, **Coaching call**, **General meeting**, or **Program coaching**. Add a focus if you have one and choose whether to save the transcript. Get everyone's agreement to use AI capture before starting.
5. For browser calls, select the meeting tab and enable audio in Chrome or Edge's sharing picker. For a desktop meeting app on Windows, choose an audio-capable window or screen and enable audio in the picker. A full-screen choice can include other system sounds. The app uses the two audio tracks. It does not process, save, or send video frames. Headphones prevent feedback and keep your mic from picking up remote participants a second time.
6. Meeting audio continues to transcribe until you end the session. **Turn on coaching** enables automatic cues and highlights. New live sessions start with coaching off. **Turn off coaching** stops automatic text-model requests. You can still **Ask AI** a question or **Mark that** to save the last line in Highlights. Transcription continues to use OpenAI while coaching is off. End the session before closing the tab so the last audio can be processed.

In a full Chrome or Edge tab, choose **Float cues** after starting a session. The cue, quick actions and question box move to an always-on-top window. **Dock cues** or the floating window's close button returns the controls to the main tab. Keep the Meeting Assistant tab open during the session.

For in-person meetings, select **Room or phone mic**. **Manual notes only** accepts typed or pasted exchanges without requesting a capture permission.

Your own lines are labeled **You** in the transcript. If you want lines labeled with your name to count as yours, and coaching questions that address you by name to get a suggested reply, set `MEETING_ASSISTANT_USER_NAME` to your first name before starting.

## Your notes

By default the app reads Markdown notes from a `vault` folder inside the project folder, and saves transcripts in a `sessions` folder there. Both folders stay out of Git. Point `MEETING_ASSISTANT_VAULT` at an Obsidian vault, and `MEETING_ASSISTANT_SESSIONS` at another folder, to use your own locations.

The app looks for these notes when they exist:

| Note | Used for |
| --- | --- |
| `canon/brand.md`, `canon/offers.md`, `canon/audience.md`, `canon/proof.md`, `canon/process.md`, `canon/voice.md`, `canon/visual.md` | Your positioning, offers, audience, proof, process, voice, and visual notes |
| `canon/reference/branding-method.md`, `canon/reference/founder-and-bios.md` | Your method, and your founder record when you ask about yourself |
| `ops/pricing.md` | The price table. Put current prices under a `## Service model & exact pricing` heading as a Markdown table with a dollar amount in each row |
| `sales/discovery-call-practice.md` | Your discovery call practice notes |
| `case-studies/*.md` | Published case studies, read from their frontmatter |
| `coaching-notes/*.md` | Dated coaching and decision notes, used in coaching playbooks and when you ask a question |

To bring a project or prospect note into a particular session, paste a vault-relative Obsidian link such as `[[folder/note]]` into **Meeting focus**. The app does not edit your notes or send messages to people in your meeting.

Automatic coaching uses up to seven relevant excerpts. Ask AI uses up to ten excerpts and a longer transcript window. Open **Model and context reviewed** under an answer to see what was sent. The citations immediately below the answer show what the model used.

- **Discovery call** coaches the live close from `coaching/discovery-close.md` and routes price and payment questions to the price table, scope to offer notes, and evidence to proof and case studies.
- **Coaching call** adds current decision notes. The focus or latest question helps it find the decision, an open assumption, a result, or a useful follow-up for your coach.
- **General meeting** focuses on questions, decisions and ownership. **Program coaching** additionally uses `coaching-notes/strategies.md`.

## Discovery coaching

On a discovery call the assistant stays quiet until a moment that matters. It reads the transcript for the stage (rapport, discovery, playback, the ask, objection handling, next step) and for three things from the prospect: their goal, what is in the way, and what they believe other people in their field get wrong.

- A vague answer gets one short follow-up.
- If one of those three is still missing once the call is underway, the cue is one question to surface it.
- When all three are in, the cue plays them back in their words and ends with "Is that right?" No price before they agree.
- After a yes, the cue is one offer matched to what they said, with the price from the price table, then "Want to get started?" The next cue is "Now stop talking."
- Hesitation after the ask (think about it, not sure, budget, a partner, timing) uses Loop 0 with their goal, word for word, then Loop 1, then a close for the reason they named.
- After several nos, or when the call is ending with nothing booked, the cue books the next call. It will not say "let me know."

Edit the words in `coaching/discovery-close.md`. It ships as an example playbook with example offers. Keep the headings, and keep the `[goal]`, `[reason]`, `[offer]`, and `[price]` slots. Prices stay in `ops/pricing.md`, which is the only price source. Saved transcripts include each live cue with its timestamp.

## Saved sessions

Ending a session writes a note named for its start, such as `2026-11-20 1443 General meeting.md`. While a session runs, each entry is appended to a journal with the same name in `sessions/journals`. **Download transcript** exports the current version while you're in the app, and stays available after you end the session. If the app closes before you end a session, the next start on the same computer writes that session's note from its journal.

With **Save the transcript** unchecked, the app keeps a short recent transcript in memory and clears it at the end. Audio snippets still go to OpenAI for transcription. If the connection drops, review any marked gaps. The app does not keep an audio file.

## Use the phone microphone and screen

The phone uses its existing microphone. If it sits next to a laptop for an online meeting, the laptop must play through its speakers. If you use headphones, run Meeting Assistant on the computer and capture computer audio directly.

The phone and the computer need to be on the same private network. Set up trusted HTTPS so the phone browser can open its microphone.

1. On the computer, use `ipconfig` to find the Wi-Fi IPv4 address. From the project folder in PowerShell, run `& '.\Phone Mode.ps1' -Address <computer IPv4 address>`. Close the localhost server first if it's running. The script creates the local certificate the first time, then displays the paired URL.
2. Transfer the displayed **meeting-assistant-ca.crt** file to your phone and install and trust it using your phone's certificate settings. On iPhone, install the profile and turn on full trust under **Settings, General, About, Certificate Trust Settings**. Transfer the public certificate only. Keep the private keys on the computer. If you already have a trusted certificate, you can supply `MEETING_ASSISTANT_PHONE_HOST`, `MEETING_ASSISTANT_TLS_CERT`, and `MEETING_ASSISTANT_TLS_KEY` to the server directly.
3. Open the exact paired URL from the computer's terminal on the phone. If Windows asks about network access, approve it for your private network only. Use **Room or phone mic** and keep the tab in the foreground. The phone connects to the server on the computer and does not need an OpenAI key stored on the device.

The pairing link changes whenever the server restarts. Keep the terminal open during a session. If the Wi-Fi IP changes, repeat certificate setup for the new address.

## Optional hosted mode

`worker.mjs` and `wrangler.jsonc` are an optional Cloudflare Worker version of the same app, protected by Cloudflare Access. The checked-in configuration uses placeholder domains, an example owner address, and placeholder vault settings. Replace them with your own before deploying, and store the OpenAI key as a runtime secret named `OPENAI_API_KEY`.

In hosted mode, notes come from an uploaded Obsidian context export instead of local files. Create one with `node export-obsidian.mjs <new-json-path> [vault-relative-note.md ...]`, then choose it under **Obsidian context and saved transcripts**. A signed GitHub Actions workflow in your vault repository can also publish that export if you configure `VAULT_REPOSITORY`, `VAULT_SYNC_WORKFLOW`, and `VAULT_SYNC_AUDIENCE`.

## Development

```
npm test
```

The hosted checks need the development dependency: `npm install`, then `npm run test:hosted`.

## License

MIT. See [LICENSE](LICENSE).
