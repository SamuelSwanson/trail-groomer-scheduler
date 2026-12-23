# Trail Groomer Scheduler

A free web page that schedules two groomers a day, tracks each groomer's two waivers, and prints a monthly calendar.
It needs **Chrome or Edge** on a Mac or PC.

## Where the data lives
In a folder the user picks on their own computer. The page never uploads it.

- `data.json`: groomers and schedule
- `backups/`: a copy of `data.json` from each day it changed (the newest 60)
- `waivers/`: signed waivers

**Never put that folder or the contact list in this repo.** Back it up, for example with Time Machine.

## Using it
1. Choose a folder, then **Import sheet**. Red text is read as "can't groom."
2. Open everyone marked **Check**, confirm their days, and save.
3. On **Schedule**, pick a month and click **Auto-fill month**. Click any day to change it.
4. If someone must work a certain day every week, such as for inspections, edit them and check **Always on** for that day. Then re-fill the month.
5. To schedule someone 1 to 3 days a week, edit them and set **Days a week, at least** to 1 and **at most** to 3. Auto-fill never goes over the most (except for always-on days) and aims for the least.
6. Waivers can have an **Expires on** date. The schedule warns about any shift after that date, but never blocks it.
7. **Print**, or choose "Save as PDF" in the print window to email it.

## Development
There are no dependencies and no build step.

- `npm start`, then open http://localhost:8123 (add `?demo` for practice data kept inside the browser)
- `npm test`
