<p align="center"><img src="public/icons/mark.svg" alt="" width="72"></p>

# Open Translate

[简体中文](README.md) · English

Read web pages in two languages, translate video captions, or work with images and documents. Click the floating button to translate a page and click again to restore it. Open Translate runs as a standalone userscript or a browser extension.

**[Install the userscript](https://github.com/652036/open-translate/raw/refs/heads/main/userscript/open-translate.user.js)** · [Download the source](https://github.com/652036/open-translate/archive/refs/heads/main.zip) · [Build the extension](#build-the-extension) · [MIT](LICENSE)

![Original English text with a Chinese translation under each paragraph](docs/screenshots/reading.png)

## Quick start

1. Install [Tampermonkey](https://www.tampermonkey.net/) and allow user scripts in your browser. Open the [install link](https://github.com/652036/open-translate/raw/refs/heads/main/userscript/open-translate.user.js) and confirm the installation. If the browser downloads the file, import the `.user.js` file in Tampermonkey.
2. Reload a page. On a phone, drag the floating button and release it to open the panel. You can also right-click, long-press or press `Alt+S` to choose a language, service and display mode.
3. Click the button or press `Alt+A` to translate. For video, turn on captions in the player first. The script can translate captions the player exposes. It cannot read subtitles painted directly into video frames.

While a paragraph is being translated, a small ring appears beside it without changing the layout. Quick results skip the indicator.

**Reconnecting.** If a page translation loses its connection, keyless Google and Microsoft translation retry up to three times. The reader waits while offline or hidden, then starts with one nearby paragraph. Restoring the original cancels recovery. Rate limits, paid APIs and custom services still require a manual retry.

**Custom models.** Open **Service → Set up** on a phone or the sliders button on desktop. Choose **OpenAI Compatible**, enter a base URL such as `https://api.example.org/v1` and your key, then use **Fetch models**. Choose a model and click **Save & test** to set the default and test it with “Hello, world!”. A failed test leaves the saved service selected. The list request sends your key to the specified service without page text. Manual entry is available if the service has no model list.

**Permission change in 0.7.0.** The userscript adds `@connect *` for custom domains. An update may require confirmation. If Tampermonkey prompts, check the hostname and choose **Always allow domain** only for a trusted service. Other managers may grant access to every domain at once.

**Privacy.** The first translation sends the selected text and any linked captions to the chosen provider. The default is an unofficial Google Translate endpoint. Other options include Microsoft Translator, your own API and local models. API keys are stored locally without additional encryption. The extension shows the full key in its settings. The userscript shows it in a browser dialog when you tap **View or edit key**. Keep keys out of screenshots. See the [privacy guide in Chinese](PRIVACY.md).

**Reading position.** When you go back to an X timeline or move between views in a single-page site, the reader tries to return to the same post or paragraph. Scrolling stops the adjustment. On X, the reader translates the preview first and updates it when you select **Show more**.

**Updates.** Version 0.7.4 asks the userscript manager to check public metadata without login cookies every 12 hours. For an immediate check, open **More → Check for script updates**. Tampermonkey controls installation. Keep the original script entry when upgrading to preserve settings. You do not need a GitHub account.

## Build the extension

Use the extension for screenshots, image OCR and PDF translation. Install Node.js 24 and npm 11, then run the following commands in the project directory.

```sh
npm ci
npm run package
```

- In Chrome or Edge, open `chrome://extensions` or `edge://extensions`, enable developer mode and load `dist/chromium` as an unpacked extension.
- In Firefox, open `about:debugging#/runtime/this-firefox` and load `dist/firefox/manifest.json` as a temporary add-on. Firefox removes temporary add-ons on restart.

The extension and the userscript keep separate settings. Enable one at a time. The build writes ZIP files and checksums to `artifacts/`. The repository is public. The npm publication guard prevents accidental package uploads.

## Contribute

[Report a bug, a translation problem or a feature request](https://github.com/652036/open-translate/issues/new/choose) in English or Chinese. For mistranslations, include a short example, the output, your suggested wording, the language pair and the provider. Replace real account details with fictional ones.

For a security issue, check [Security](https://github.com/652036/open-translate/security) for a private reporting option. If unavailable, open a blank issue requesting a private contact method. Keep vulnerability details and credentials out of public discussions.

Fork the repository, create a branch from `main`, add regression coverage and explain what you tested. Run `npm run check` and `npm test`. If you change the userscript or shared code, run `npm run build:userscript`, review the generated files and verify them with `npm run check:userscript`. Include the generated changes in your pull request.

[Contribution guide](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Security policy](SECURITY.md) · [Changelog](CHANGELOG.md) (in Chinese)

## Licensing

Original project code is licensed under the [MIT License](LICENSE). Third-party components retain their licenses, including [MPL-2.0 site rules](third_party/immersive-translate/README.md), [CC0 and MIT name data](third_party/brands/README.md), [Apache-2.0 speech components](third_party/vosk/README.md) and ISC/MIT icons. Preserve attribution, applicable license texts and the modified rule source when redistributing.
