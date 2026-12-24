# Signing in to the web UI

The web server's config file decides how people get in: `"sign_in": "password"` (the default) or `"google"`. Only one of them
exists at a time; the server refuses the other one's requests.

- **password**: the first visitor within a few minutes after the start creates the admin account. Admins make the other
  accounts, each with a temporary password.
- **google**: people press "Continue with Google". Only those on a list that the admins keep get in. There are no passwords,
  no setup page and no temporary passwords. Meant for an address that is open to the internet.

## Setting up Google

1. In the [Firebase console](https://console.firebase.google.com): a project with a **web app**, and under *Authentication*
   the sign-in method **Google** switched on.
2. Under *Authentication > Settings > Authorized domains*: the domain people open the app under. (`localhost` is there
   already, for trying it out.)
3. Under *Authentication > Settings > User actions*: keep **email enumeration protection** on. It stops people from giving
   their Firebase account an address they haven't proven is theirs.
4. In the config file, with the values that the console shows for the web app:

   ```json
   "sign_in": "google",
   "firebase": {
     "api_key": "made-up-key-0123456789",
     "auth_domain": "made-up-project.firebaseapp.com",
     "project_id": "made-up-project",
     "app_id": "1:234567890:web:0a1b2c3d"
   },
   "first_admin_email": "ada@example.com"
   ```

   These aren't secret (every visitor's browser gets the `firebase` part), but they belong in the config file on the server,
   not in the repo. A service account isn't needed.
5. Put people on the list (below) and start the server. Whoever signs in as `first_admin_email` is an admin.

If the API key is restricted to certain websites (*Google Cloud console > Credentials*), signing in fails: the app sends no
`Referer`. Restrict it by API instead: Identity Toolkit is the only one it needs.

## The list

- **In the app:** *Settings > People*. One address on each line, with a name after `|` if you like. Removing someone signs them
  out everywhere at once, and stops their API keys, their shared links and a reply that is being written. Their chats stay, and
  come back when they are put on the list again (an admin comes back as an ordinary member). Deleting the account is a second
  step.
- **On the server**, also before the first start:

  ```sh
  scripts/web.sh allow-people prod < people.txt
  ```

  ```
  # email | note
  bea@example.com | Bea
  cy@example.com
  ```

  Empty lines and lines with `#` are skipped, and who is on the list already stays as they are. If one line is wrong, it says
  which, and adds nobody. It only prints how many were added. They are ordinary members; an admin can make them admins later.
- Addresses are compared letter by letter, without upper and lower case: `a.b@gmail.com` and `ab@gmail.com` are two. Write them
  the way the person's Google account shows them.
- The first admin always gets in, and no other admin can change that. To make it someone else, change the config and restart.

## What to know

- An account belongs to a Google account, not only to an address. If an address gets a new owner, they stay out until an admin
  has deleted the old account.
- **Shared links**, to files and artifacts, are for people without an account. A link for anyone opens right away, without signing in and without
  anything from Google. One for chosen people needs signing in, so those people have to be on the list too. When a link's owner
  is taken off the list, it stops working, and works again once they are back.
- The Firebase project can serve other apps too: being known there gives nobody access here. It works the other way round as
  well: whoever tries to sign in here gets a user in that Firebase project, also without being on the list.
- The server needs to reach `www.googleapis.com`, for Google's public keys. While it can't, nobody can sign in; those who are
  signed in don't notice.
- **Switching a server that had passwords:** everyone is signed out. Accounts that aren't on the list are disabled; an account
  with the address of someone who is becomes theirs. Going back is possible, but the disabled accounts stay disabled until an
  admin enables them, so copy the database first, and use the present admin's address as `first_admin_email`.
