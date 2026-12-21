# E-mail in Agera: manual

This manual explains how business e-mail works in Agera, how HQ manages it, and how to use the test webmail to see what a customer received.

## 1. How it works

- **Your own mail server stays the master copy.** Agera connects to each mailbox with the standard protocols IMAP (receiving) and SMTP (sending). Outlook, Thunderbird and phones keep working alongside Agera.
- **Receiving:** a separate mail service on the server checks every connected mailbox about every 30 seconds and stores a searchable copy in Agera (Inbox and Sent, the last 90 days on first connection).
- **Sending:** mail written in Agera is sent from the person's own address, through their own mail server, and a copy is placed in their Sent folder.
- **Linking to clients:** sender and recipient addresses are matched to contacts and clients. Mail linked to a client becomes part of that client's history and is visible to everyone who may see that client (their portfolio). A reply to a proposal e-mail moves the deal to Negotiation.
- **Credentials:** server settings and mailbox passwords are stored per Workspace, in the database, never in the code. Passwords are encrypted (AES-256-GCM) with a key that is kept in the server settings file (`MAIL_SECRET_KEY` in `.env.production`), not in the database. A password is never shown again after it is entered, not even to HQ.

## 2. Managing mailboxes (HQ only)

Ordinary users cannot connect, change or disconnect a mailbox. Everything is done by HQ in **Symphony › Governance & admin › E-mail accounts**.

| Section | What you do there |
|---|---|
| **Mail servers per domain** | Add a domain (for example agerasystems.eu). Agera fills in the servers where it can (one.com: IMAP imap.one.com:993 TLS, SMTP send.one.com:465 TLS). **Test** checks both servers. |
| **Mailbox per person** | Connect a mailbox to a colleague: address and password. **Test** logs in first; **Change**, **Test** and **Disconnect** per person. Status shows Connected, last sync, or the exact error. |
| **Shared mailboxes** | Addresses such as finance@ used by several people. Under **Change** you choose who may use it; only those people can read it and send from it. |
| **Checks on outgoing mail** | Rules that every e-mail sent from Agera is checked against (see section 4). |

Shortcuts: **People & access** has a **Mailbox** column per person, and **Workspace setup** and **External systems** link to E-mail accounts.

What users see: **Preferences › My mailbox** (their name, top right) shows only the status and says that the administrator manages it.

### Current set-up of the agera Workspace

| Who | Address | Mail server |
|---|---|---|
| Hans | hansvanoers@agerasystems.eu | one.com (real) |
| Shared: finance@, development@, marketing@ | @agerasystems.eu | one.com (real); only Hans has access for now |
| The 12 other colleagues | firstname.lastname@test.agerasystems.eu (their sign-in name) | internal test mail server |

The demo Workspaces use the internal test mail server for everyone: colleagues (agera-demo.nl, .be, .de, .fr, .es, .co.uk, vanguard-demo.nl) and all clients, contacts and stores (addresses ending in `.example`, which can never reach a real company).

## 3. Using e-mail as a user

- **Mail** is in the menu of each suite (Symphony › Workflow › Mail, Nexus › Documents & mail › Mail, Retail Power › Mail). It has **Inbox**, **Sent**, **Outbox** (everything you sent from Agera, with its status) and **To approve** (for managers).
- People with access to a shared mailbox can switch to it at the top of Mail and choose it as **From** when writing.
- **Client and deal pages** have an **E-mail** tab with the full history and a button to write a new e-mail.
- **Other places that send mail** (New Agera.email, proposals, store e-mails, mail merge) send from your connected mailbox through the same outbox. Without a connected mailbox they open your own e-mail program instead.

## 4. Checks on outgoing mail and approval

Every e-mail sent from Agera passes the outbox. Nothing can send around it.

Rules (Governance & admin › E-mail accounts › Checks on outgoing mail), each with an action **Warn** or **Hold for approval**, optionally only for certain roles:
- **Phrase:** words or sentences, such as promises or claims.
- **Amount above:** any amount in the subject or text above a limit (e.g. € 12.500).
- **Attachment:** e-mails with attachments.
- **Unknown recipient:** recipients that are not a known client or contact.

Statuses the sender sees:

| Colour | Status | Meaning |
|---|---|---|
| Grey | Queued / being sent | Checked and on its way. |
| Green | Sent | Delivered to the mail server. |
| Orange | Check before sending | A rule warned. The sender reads the findings and chooses Send anyway, Edit or Withdraw (Mail › Outbox). |
| Red | Waiting for approval | A rule held it. The sender's team lead, a manager above them or HQ approves or rejects it in Mail › To approve. The sender is told the outcome. |
| Red | Rejected | A manager rejected it, with a comment. |
| Red | Not sent (failed) | The mail server refused it; the reason is shown, with **Send again**. |

Every check, hold, approval and rejection is logged in the audit log. Mail sent straight from Outlook or a phone does not pass these checks.

## 5. Test webmail: seeing the customer's side

The internal test mail server holds the mailboxes of the test colleagues, the demo clients, contacts and stores. The test webmail (Roundcube) lets you open any of them and see exactly what that person received, and reply as them.

**Open it**
1. Go to **https://app.agera.systems/testmail/**.
2. The browser asks for a user name and password. User: `testmail`. Password: the value of `TESTMAIL_PASSWORD` in `/opt/agera-symphony/agera/.env.production` on the server. To read it: `grep TESTMAIL_PASSWORD /opt/agera-symphony/agera/.env.production`
3. On the Agera test mail login page, enter the **e-mail address** of the person whose mailbox you want to see, and **any password** (the test server does not check it).

**Find a customer's address:** in Agera open the client (Nexus › Clients) and look at **Contacts**, or the address on the client card. Example: `contact2@abnamroondernemendem.example` (ABN AMRO Ondernemen, demo).

**Typical test: mail to a customer and back**
1. In Agera, sign in as a demo colleague (e.g. Iris Bakker) and send an e-mail to a client contact from Mail or the client's E-mail tab.
2. In the test webmail, sign in as that contact. The e-mail is in the Inbox within seconds: check sender, subject, text and attachments as the customer sees them.
3. Press **Reply**, write an answer and **Send**.
4. Back in Agera, the reply appears in Iris's Inbox within about a minute, linked to the client and shown on its E-mail tab.

To switch to another person, use **Logout** (bottom left) and sign in with another address.

**Limits**
- Only addresses on the internal test server work in the webmail: `@test.agerasystems.eu`, the demo domains and `.example` addresses. Real one.com mailboxes (hansvanoers@, finance@ etc.) are read in your normal one.com webmail or mail program.
- The internal test server is closed to the internet. Mail between one.com and the test addresses does not arrive in either direction. To test with a real one.com mailbox, use one.com addresses on both sides (e.g. hansvanoers@ ↔ finance@).
- The test mail server holds mail in memory, so a helper (`demomail-keeper`) copies every test mailbox to disk each minute and puts it back after a restart. Mail from the last minute before a restart can be lost, and restored mail shows with the read/unread state it had at the last copy.

## 6. Technical notes (server)

| Item | Where |
|---|---|
| Mail service (sync and outbox) | container `mail-worker` (same image as the backend) |
| Internal test mail server | container `demomail` (GreenMail), IMAP 3993 / SMTP 3465 inside the server network only |
| Test mail kept across restarts | container `demomail-keeper`, copies in volume `demomail-data` (every minute) |
| Test webmail | container `testmail` (Roundcube), behind the proxy at `/testmail/` with its own password |
| Start test mail server, webmail and demo mailboxes | `./deploy.sh seed-demo-mail` |
| Encryption key / webmail password | `MAIL_SECRET_KEY` / `TESTMAIL_PASSWORD` in `.env.production` (generated by `./deploy.sh` if missing; keep with your backups) |
| Organisation SMTP relay (system mail such as invitations) | separate, optional; shown on Symphony › External systems |
