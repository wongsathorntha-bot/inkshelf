# InkShelf

Read, write on and search the PDFs in your Google Drive, on iPhone, iPad, Mac and Windows.

**Open the app: https://wongsathorntha-bot.github.io/inkshelf/**

## Register it with Google (once, a few minutes)

Google only lets registered apps sign people in. It is free.

1. Open the address above and press **Sign in with Google**. The app shows the one Google page you need and the address to paste there.
2. Google then shows a Client ID and a client secret. Paste both into the app and press **Sign in with Google**. On Google's page, tick every box.

Use the Google account whose Drive you want to work with: this kind of registration works only for the account that made it. (For other people with their own Drive, the setup page has a second, longer way for up to 100 people.) A hospital or university account may need its administrator's permission, a personal Gmail account does not.

The app then shows one line for the file `config.js`, with a link to the right page on GitHub. Put it there. From then on every device has the sign-in button ready.

## Your other devices

Open the same address and press **Sign in with Google**. Nothing else.

| Device | Install it like an app |
|---|---|
| iPhone, iPad | In Safari: Share, Add to Home Screen. **Then** open it from the Home Screen and sign in there. |
| Mac | Safari: File, Add to Dock. Chrome or Edge: the install button in the address bar. |
| Windows | Edge or Chrome: the install button in the address bar. In Edge also: three dots, More tools, Apps, Install this site as an app. Then it is in the Start menu. |

If signing in does not work on a device: on one that is signed in, open Settings, Your other devices, Show code, and use that code.

## What it does

- **Opening:** a PDF from anywhere in Drive (also shared folders and shortcuts) is copied into the Drive folder `InkShelf`. The original is never changed. The Google Drive view shows covers or a list, the button at the top right changes that.
- **From other apps (iPhone, iPad):** in the other app, Share, Drive (the Google Drive app), then choose the folder `InkShelf`. The PDF shows up in InkShelf within seconds, with a button to open it. If it was saved to the top of My Drive instead, InkShelf offers to move it. On an iPad you can also drag a PDF from another app onto InkShelf. Apple does not let web apps appear in the Share menu themselves.
- **From other apps (Mac, Windows):** drag PDFs onto the window, or copy them in Finder or File Explorer and paste them into the library. With InkShelf installed from Chrome or Edge, also right-click a PDF, Open with, InkShelf. Add PDF, From another app shows the steps for the device you are on.
- **New files:** what you add on one device (PDFs, notebooks, text documents) syncs with Google Drive and your other devices as usual, and every device also **keeps its own copy**. So it opens at once, without downloading it again, and also without internet. A new PDF from another device is downloaded in the background while InkShelf is open there. PDFs that were in the library before are downloaded when you open them, or all together with Settings, Keep every PDF offline. Settings, New files has the switch for this. There you can also choose that what you add stays only on this device: such PDFs have a small sign, the list Only on this device shows them, and Upload sends them to Google Drive later.
- **InkShelf Drive:** your PDFs in folders, with folders inside folders. They are real folders in the Drive folder `InkShelf`, so whatever you change in the app or in Google Drive shows up on the other side. Drag PDFs and folders onto a folder, or choose Move to folder in their menu. Select several moves or deletes many at once. A folder's menu, Colour, gives it a colour, the same one as in Google Drive. Only PDFs show up in the app, not shortcuts or other kinds of files.
- **Several folders at once:** New folder, Several folders at once. Write one name per line. A line that starts further to the right becomes a folder inside the one above it, and so does what follows a slash (`ICU / Drips`). The list below shows what will be made. A list copied from Word or Notes works as well.
- **Tags:** a tag has a colour and a name, and a PDF can have several, whatever folder it is in. The plus sign beside Tags at the left makes a new one (on a phone: the menu of a PDF, Tags, New tag). Give it to PDFs with Choose PDFs, with Tags in the menu of a PDF or a folder, for several at once with Select several, Tag, or drag them onto it. Tap a tag to see all its PDFs together. Its three dots change the name and colour, or delete it: the PDFs stay. Tags sync between your devices, but Google Drive itself does not show them.
- **A folder you already have:** Settings, App folder, Change makes it the folder of the app. Its PDFs and subfolders are then your library, nothing is copied, and what you write is saved in these PDFs themselves.
- **Whole folders:** in Open from Google Drive, open a folder and press Copy this folder with its subfolders. From a computer: Add PDF, Folder from this device, or drop the folder onto the window.
- **Names:** a new PDF whose name says nothing (`ehab368.pdf`, `document (3).pdf`) is named by its title, and a message lets you undo it. A new text document takes its first heading. Settings, New files, Name them by their title: only unclear names, always, or never. For PDFs you have already: Rename in the menu offers the title, and Select several, Rename lists the titles of all of them, to change by hand and to number if you like. Scans work too, that takes a few seconds.
- **Tabs:** every PDF you open gets a tab at the top. Tap a tab to change to that PDF: page, zoom and undo stay as they were. The plus sign opens another one, and Select several, Open opens many at once. The arrow at the left leads to the library while the PDFs stay open, and after a restart the tabs are back.
- **Two PDFs side by side** (iPad, Mac, Windows): with a PDF open, press the button with two halves at the top right. Then choose one that is open already, one you read lately, or any other from the library. In the library: Select several, two PDFs, Side by side. Each side has its own page, zoom, tool and undo, so you can read on one side and write on the other. **Drag the bar between them** to give one side more room, or to the edge to close a side. A double tap on it makes both equal again. The two buttons at the top right change the sides and put one PDF above the other, which happens by itself when you hold an iPad upright. A tab at the top opens its PDF on the side you used last. After a restart both are back. The same PDF cannot be on both sides, and a phone is too small for this.
- **Contents:** the panel button at the top right, then Contents. For a PDF that has none, Make contents builds them from its headings, in Thai and English. Each entry can be renamed, moved or removed, and Add this page puts in the page you are on. They are written into the PDF, so other programs show them as well. Settings, Reading, Make contents by itself does this for every PDF you open. A scan needs text recognition first, the app offers it.
- **Bookmarks:** in the panel, tab Pages, every page has a bookmark at its corner. One tap sets it, another one takes it away. The tab Bookmarks lists them.
- **Annotated:** this tab of the panel shows only the pages you have written on, highlighted or added something to, with a sign for what is there: pen, highlighter, text or picture. Tap one to go there. To copy the text you have highlighted and typed: three dots, Share or save a copy, Copy the text I highlighted and typed.
- **Two small signs beside every PDF**, below its cover, in the list and at the top of an open PDF. The **cloud** is Google Drive: with a check mark the PDF is in sync, with an arrow it is waiting to upload or a newer version is there, crossed out it is not in Drive, and a red triangle means that something went wrong. The **device** is where you are: with a check mark the PDF is stored here as well and opens without internet, an empty dashed one means that it is downloaded when you open it. A ring fills up while a PDF is uploaded or downloaded. Tap the signs to read what they mean, and to keep the PDF on this device or remove the download.
- **Syncing:** handwriting reaches your other devices within seconds. The PDF itself is updated in Drive when you close it or go back to the library, with annotations that every PDF program shows.
- **Smaller PDFs:** when a large PDF is saved to Drive, the app asks whether to store its pictures with less detail. Settings, PDF size when saving to Drive, sets the answer for good. For a PDF that is already in the library: its menu (three dots), Make smaller.
- **Scrolling:** up and down as one long sheet, with only a thin line where the next page begins. What you write can run on over that line. Or sideways, page by page. In a PDF: the Scroll button at the top right, beside View (on a phone: three dots, Scroll).
- **Scrolling sideways:** every page fills the screen, whatever size the other pages have, and **you cannot zoom out any further than that**. The button beside the page number (on a phone: three dots, View) sets how: Whole page (it fits the width or the height), Fit to width (move up and down inside the page) or Fit to height. Zoom in as far as you like.
- **Several pages at once:** the button beside the page number (on a phone: three dots, View) shows one page, two side by side (1 × 2), two one above the other (2 × 1) or four (2 × 2). You can write on each of them.
- **Finger and Apple Pencil:** as soon as you write with a pencil, your finger moves the paper and only the pencil draws, in every drawing tool. The app remembers this. The button with the finger in the toolbar changes it.
- **The hand and the text cursor:** the first tool moves the page. The second one, which looks like an I, selects text: drag over the words with the mouse, the pencil or a finger. The page moves along when you reach the upper or lower edge. A double click takes a word, a triple click its line, and Shift with a click goes on to there. The small bar above the text highlights, underlines or copies it. With the hand you can still take a word: double-click it, or hold a finger on it. A page that is only a picture needs text recognition first, the app offers it.
- **Five colours:** the pens have five colours, and the highlighters have five of their own. To change them, tap the colour wheel at the end of the row, or tap the colour in use once more. There you can **change a colour, remove it, or add one** when a place is free, also those that came with the app. Five is the most. What you have written already keeps its colour. All your devices have the same five.
- **Zooming:** spread or pinch two fingers, on the screen or on a trackpad, or hold Ctrl (Mac: Cmd) and press + or −. Two fingers that move together only scroll. Cmd or Ctrl and 0 goes back to the usual size.
- **Fit to width:** when you scroll up and down, zooming in or out **stops when the page is as wide as the screen**. Zoom further to go past it. The button beside the page number (on a phone: three dots, View) has Fit to width, which opens every PDF at this size, and Lock at page width, which turns the stop off and on. On iPad and iPhone both are on from the start, on a computer only the lock is.
- **More pages:** tap Add a page below the last page and choose a template. Or drag past the last page and let go when it says "Release to add a page": the new page looks like the last one. Three dots, Add a page puts one in anywhere, and Change the paper gives a note page another template.
- **A picture as a page:** the picture button, As the next page. Or Add a page, Picture as a page, before this page, after it or at the end. Every picture becomes a page as wide as the one beside it, and you can write on it at once. Photo as a page takes one with the camera. A picture that lies on a page already has a button for this in its menu.
- **Text pages, like in Word:** in the library, Add, New text document. Or inside any PDF: Add a page, Text page. Tap the page and type, the text goes on to the next page by itself. The toolbar has headings, 12 fonts for Thai and English, size, bold, italic, underline, colours, highlighting, alignment, lists, indents and line spacing. Three dots, Page setup changes paper size, upright or wide, margins (also those of a Thai official letter), spacing and page numbers, for the whole text at any time. Text copied from Word or Google Docs keeps its headings, lists and looks. The pencil, the highlighters and pictures work on these pages as well, and headings appear in Contents. There are no tables yet, and text does not flow around pictures.
- **Text boxes:** the button T, then tap anywhere on a page. A box has the same fonts, bold, italic, underline, colours and lists, for all of it or only for the words you select. The button with the note puts a colour behind the text.
- **Your own standard for text boxes:** give a box the font, size, colour and background you like, then press **Set as default** in the same bar. From then on every new text box begins like this, on all your devices. What you change in one box is only for that box. To take it back, press Default, or go to Settings, Writing, New text boxes. Without a default, a new box looks like the one you used last.
- **Templates:** blank, ruled, dotted, grid, isometric and ECG paper, Cornell, columns, legal pad, checklist, meeting, table, day, week and month planners, music, guitar tab and picture boxes. Each on white, yellow or dark paper, upright or wide. On dark paper the pens write in lighter colours.
- **Covers:** in the window New notebook, choose a cover: ten designs in twelve colours, with the name of the notebook as its title. The cover is the first page and the picture on the shelf, and the notebook opens on the page after it. When you rename the notebook, the title changes too, unless you have written something else there. For a PDF that you have already: go to its first page, three dots, Add a cover. The same place changes it or takes it away.
- **Pictures:** the picture button, On this page. Drag it, or pull its corner to resize it. Crop cuts it, and nothing is lost: you can always get the whole picture back. Fit to page makes it as large as the page. Merge with page turns it into a background that cannot be moved, also in other PDF programs, and you write on top of it. To move it again, tap it with the lasso and press Release. The page shows through lets the paper or text below it be seen.
- **Picture boxes:** in the templates, choose 1 × 2, 1 × 2 with text, 2 × 2 or 2 × 3. Tap a box to take a photo or choose pictures. Tap a picture for Fit width, Fit height or Whole picture, drag it to move it in its box, and pinch to zoom it. The paper with text has the same horizontal boxes as 1 × 2 and lines for text beside and under each picture: write on them, or tap them and type. Typed text stands on the lines, and long text gets smaller until it fits. Pages with the older papers (1 × 3, 1 × 4, text without lines) stay as they are. Three dots, Change the paper moves their pictures and text to the new one.
- **Two highlighters:** the first one follows the text. The second one (wavy line, key F) works anywhere, on pictures, scans, slides and in the margin: freehand, straight or as a box.
- **Text recognition (OCR):** Thai and English, on the device. **Search** covers every PDF in the library: names of PDFs and folders come first, text inside the PDFs is listed separately. The buttons All, Names and Text inside show only one of them.
- **Lock:** Settings, Lock, Set a passcode (6 or 4 digits, for this device only). Then lock the app with the button at the top of the sidebar, on a phone at the top of the library, or in a PDF with three dots, Lock InkShelf. Or let it lock itself: when it was not used for some minutes, or as soon as you leave it. Forgot the passcode? Sign in with the Google account of your library, and it is taken away.
- **Backup:** Settings, Backup, Set up. InkShelf copies every PDF, with everything you wrote in it, into a second folder in Google Drive: `InkShelf Backup` beside the app folder, or in the Drive of **another Google account**. Every day, every week, every month, or only when you press Back up now. It goes one way: what you delete in InkShelf stays in the backup. Only what has changed is copied again, and the last 3 versions of a changed PDF are kept (or none, 1 or 10). To get a PDF back, choose Open from Google Drive and look in that folder.
- **Without internet:** PDFs stored on the device open, and what you write is sent later.

## Good to know

- A PDF with the sign Only on this device is in no backup: when that device or its browser data is lost, it is lost with it. Upload what matters.
- Syncing happens while the app is open, and so does the backup. A web app cannot do either in the background.
- The lock keeps other people out of the app. It does not encrypt the PDFs that are stored in the browser, so lock the device itself as well.
- A backup in another Google account needs a registration of its own, because an app for personal use only lets one account in. The window shows the steps. That account can then see your app folder, but not change it.
- On iPhone and iPad, use it from the Home Screen. Safari may delete the data of websites that were not used for 7 days.
- Another program (Preview, Acrobat) may change a PDF in the app folder as well, for example to sign it. InkShelf then loads the new version: your ink and text boxes stay editable, typed text pages become fixed pages. Finish typing first.
- The app keeps its helper files in `InkShelf/_InkShelf data (do not edit)`. Leave that folder alone.
- PDFs that are protected or signed keep their size, because a change would break the protection or the signature.
- After "Make smaller", Google Drive keeps the larger version for 30 days (three dots of the file, File information, Manage versions).

## Safety

- There is no server in between: the app talks only to Google. Your PDFs are in your Drive and in your own browsers, nowhere else.
- The Client ID may be public. The **client secret** may not: type it only inside the app, never put it into a file on GitHub. For your other devices it is kept in a hidden folder of your own Drive that only this app can read.
- Other pages under the same `wongsathorntha-bot.github.io` address could read the data of this app in your browser. Host only your own pages there.
- To cut a lost device off: https://myaccount.google.com/connections, choose InkShelf, delete all connections. Then sign in again on your other devices.

## Updating

Every change on the branch `main` is online a minute or two later. Raise `CORE` in `sw.js` with each change, then the app offers a restart when it has found the new version. Keep `config.js` as it is.

The app is plain HTML, CSS and JavaScript modules, without a build step. It uses PDF.js, Tesseract.js, perfect-freehand, qrcode-generator, jsQR and the fonts Bai Jamjuree and Sarabun. The licence notes are in `vendor/`.
