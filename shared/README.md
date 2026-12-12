# Class decks

Every `.apkg` file in this folder shows up for everyone on the Quizki home page under **🎓 Class decks**.
People tap **+ Add** once; after that the deck updates itself whenever you replace the file here.

**To share a deck:** in Quizki open the deck → ⋯ → Export (or in Anki: gear → Export → "Anki Deck Package"),
then put the `.apkg` in this folder and commit/push (or drag it into this folder on github.com → "Add file" → "Upload files").
The website republishes automatically a minute or two later.

**To update it:** export again with the **same file name** and replace the file. Everyone who added it gets the new and
edited cards the next time they open Quizki. Their own progress is kept, and your scheduling/history is never shared
(class decks always arrive as new cards). Cards you delete are not removed from people who already have them.

**Nicer names (optional):** add `decks.json` here:

```json
{ "Netter_Final.apkg": { "title": "Netter Cadaver Lab – Final", "description": "Every pin from the practical" } }
```

Without it, the title comes from the file name (`Netter_Final.apkg` → "Netter Final"). Keep each file under 100 MB (GitHub's limit).
