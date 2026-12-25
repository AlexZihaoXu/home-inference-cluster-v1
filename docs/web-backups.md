# Backups of the web app

`web/scripts/web.sh backup prod` copies the database and the images and files people have sent into a folder, while the app runs. A
systemd timer does it every day at 04:17, Toronto time.

## What is in it

The folder is `inference-v1-backups` next to the repo's folder (another one: set `WEB_BACKUPS` for `web.sh`, also when it
starts prod).

| File | What |
|---|---|
| `db-2026-12-23T091700Z.sqlite.gz` | the database at that time (UTC), checked and compressed |
| `db-2026-12-23T091700Z.images` | the names of the images and files that belong to it |
| `attachments/` | the images and files, each one once for all copies |
| `deleted-chats.json` | only while there is something to do: chats and artifacts that may still be in a copy, as random ids with a time |
| `.lock` | held while the backup, or the cleaning of deleted chats, works in the folder |

- **Not in it:** incognito chats, images and files that weren't sent yet, and the pictures in answers (the app fetches them again).
- **Never in it: the server key** (`server_key_file`, for prod `web/secrets/prod/server-key/server.key`). It opens the nodes'
  keys in the database, so it must not lie next to it. Keep a copy of it somewhere else, once; it doesn't change. Without it
  everything else can be restored, the nodes' keys have to be entered again, and people turn their [notifications](notifications.md) on again.
- The files are readable by their owner only. They hold everyone's chats: treat them like the app itself.
- **Kept:** the newest copy of each of the last 7 days and the last 4 weeks that have one. Older ones are removed after a new
  backup has worked, never before.
- **Deleted chats leave the copies too**, see below. So a chat that was deleted by mistake can't come back from a backup.
- One person can have up to 1 GB of files in the app, and a file is at most 30 MB: look at the folder's size now and then.
- The folder is on the same machine. For the case that the machine is lost, copy it to another one.

## Deleted chats

When a chat is deleted (by its owner, with its account, or by its age when it's an incognito one), the app takes it out of all
copies, files included: right away, but at most every 20 minutes, so within half an hour. The app has to know the folder:
`BACKUPS_DIR` in `web/deploy/prod/compose.yml`, which is the folder that `web.sh backup prod` writes to.

- Only the chats that were deleted go, by their ids. A chat that is merely missing in the app never goes from a copy, so a
  broken or empty database can't empty the backups.
- A copy with a deleted chat is written anew beside the old one, checked, and then takes its place, with its name and date. A
  stop at any point (a full disk, a power cut) leaves every copy whole; the app tries again 20 minutes later.
- A copy that can't be read stays as it is, and the log says so: `deleted chats: 1 of the backups couldn't be cleaned …`. The
  deleted chats stay on the list until that copy is too old to be kept. The others are cleaned.
- **Deleted [artifacts](artifacts.md)** leave the copies in the same way, with all their versions. The nodes aren't told, as they don't know
  artifacts. A copy of an artifact's text in a chat's files goes with that chat.
- **Copies elsewhere aren't cleaned**, on another machine for example. Copy the folder anew now and then, and delete the old one.
- What the database remembers of a deletion is in its table `forgotten`: two random ids and the time, nothing of the chat. The
  row goes when the copies are clean and every node has been told (`docs/node-api.md`).
- **The nodes** are told to forget the chat too, within a minute, by the first of the two ids. One that is off, starting, or of
  a version that can't do it yet is told when it can, and waited for as long as it's in the settings (the newest 20,000
  deletions of each). One that is taken out of the settings isn't told any more: clear its saved conversations by hand.
- An account that is removed takes its chats along. Its name and address stay in the copies until those are too old.

## The timer

```sh
cd deploy
for f in inference-web-backup.service inference-web-backup.timer; do
  sed -e "s|WEB_USER|$USER|" -e "s|WEB_DIR|$HOME/services/inference-v1|" "$f" | sudo tee "/etc/systemd/system/$f" >/dev/null
done
sudo systemctl daemon-reload
sudo systemctl start inference-web-backup.service      # try it once
sudo systemctl enable --now inference-web-backup.timer
```

- Did it work? `systemctl status inference-web-backup.service`, or `journalctl -u inference-web-backup.service -n 20`. The last
  line is `backup: done: …` or `backup: FAILED: …` with the reason.
- After a failure the unit is listed by `systemctl --failed` until a later backup works. It also fails while prod isn't running.
- The account needs to be allowed to use Docker.

## Restoring

This puts the copy in the place of what is there now. The present data stays in the volume, in `before-restore`. In bash:

```sh
cd ~/services/inference-v1/web
scripts/web.sh stop prod
ls ~/services/inference-v1-backups                     # choose one
copy=db-2026-12-23T091700Z.sqlite.gz

docker run --rm --network none --user "$(id -u):$(id -g)" -e copy="$copy" \
  -v inference-v1-web-prod_web-prod-data:/data -v ~/services/inference-v1-backups:/backups:ro \
  inference-v1-web:prod sh -euc '
    gzip -t "/backups/$copy"
    mkdir /data/before-restore
    for f in web.sqlite web.sqlite-wal web.sqlite-shm attachments; do
      if [ -e "/data/$f" ]; then mv "/data/$f" /data/before-restore/; fi
    done
    umask 077
    gzip -dc "/backups/$copy" > /data/web.sqlite
    cp -R /backups/attachments /data/attachments'

scripts/web.sh start prod
```

- The files `web.sqlite-wal` and `web.sqlite-shm` belong to the old database. They must not stay next to the restored one, which
  is why they're moved along.
- Chats that were deleted after that copy was made don't come back: the copies are cleaned of them, and those of the last minutes
  are in `deleted-chats.json`, which the app applies when it starts. (That holds for the copies in this folder. An older one from
  somewhere else brings back what was deleted since. The nodes refuse those chats until they start again: restart them.)
- `mkdir` fails if there is a `before-restore` already: look at it and remove it first.
- On a new machine: put `server.key` back into `web/secrets/prod/server-key/` too (mode 600), before the first start.
- Accounts and the list of people are as they were then: someone taken off since is back. Go through **Settings > People**.
- Look at a few chats, then remove `before-restore` from the volume: it still has everything, also what is deleted from now on.
