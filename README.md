# Trail Groomer Scheduler

A free web page that schedules two winter groomers a day, tracks volunteer hours for winter and summer trail work, tracks each person's two waivers, and prints a monthly calendar.
With Google Drive it works in any browser, including on a phone. With a folder it needs **Chrome or Edge** on a Mac or PC.

## Where the data lives
In a folder the user picks on their own computer, which the page never uploads, or in a "Trail Groomer Scheduler" folder in their own Google Drive. Both hold the same files:

- `data.json`: people, schedule, and volunteer hours
- `backups/`: a copy of `data.json` from each day it changed (the newest 60)
- `waivers/`: signed waivers

**Never put that folder or the contact list in this repo.** Back it up, for example with Time Machine.

## Using it
1. Choose a folder, then **Import sheet**. Red text is read as "can't groom."
2. Open everyone marked **Check**, confirm their days, and save.
3. On **Calendar**, pick a month and click **Auto-fill month**. Click any day to change it.
4. If someone must work a certain day every week, such as for inspections, edit them and check **Always on** for that day. Then re-fill the month.
5. To schedule someone 1 to 3 days a week, edit them and set **Days a week, at least** to 1 and **at most** to 3. Auto-fill never goes over the most (except for always-on days) and aims for the least.
6. Waivers can have an **Expires on** date. The schedule warns about any shift after that date, but never blocks it.
7. **Print**, or choose "Save as PDF" in the print window to email it.

### Volunteer hours
- Edit a person to choose **Winter grooming**, **Summer trail work**, or both.
- The **Winter / Summer** switch on the calendar changes what a day shows. Summer has no scheduling: click a day, then add people and hours.
- For winter, click a day that has happened and enter the hours for its crew and anyone who helped.
- **Hours** shows each person's winter, summer, and total hours for a calendar year.

## Google Drive setup (once)
1. In the [Google Cloud console](https://console.cloud.google.com), make a project and enable the **Google Drive API**.
2. Set up the **OAuth consent screen** as External. While it is in testing, add each person's Google account as a test user. The only scope is `drive.file`, which covers just the files this app creates.
3. Create an **OAuth client ID** of type Web application. Under **Authorized JavaScript origins**, add `https://samuelswanson.github.io`, `http://localhost:8123`, and `http://localhost`.
4. Put the client ID in `js/config.js`. It is not a secret. Don't add the client secret anywhere.

## Development
There are no dependencies and no build step.

- `npm start`, then open http://localhost:8123 (add `?demo` for practice data kept inside the browser)
- `npm test`
