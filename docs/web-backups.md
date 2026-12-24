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

- **Not in it:** incognito chats, images and files that weren't sent yet, and the pictures in answers (the app fetches them again).
- **Never in it: the server key** (`server_key_file`, for prod `web/secrets/prod/server-key/server.key`). It opens the nodes'
  keys in the database, so it must not lie next to it. Keep a copy of it somewhere else, once; it doesn't change. Without it
  everything else can be restored, and the nodes' keys have to be entered again.
- The files are readable by their owner only. They hold everyone's chats: treat them like the app itself.
- **Kept:** the newest copy of each of the last 7 days and the last 4 weeks that have one. Older ones are removed after a new
  backup has worked, never before. What someone deletes in the app is gone from the backups after about four weeks.
- One person can have up to 1 GB of files in the app, and a file is at most 30 MB: look at the folder's size now and then.
- The folder is on the same machine. For the case that the machine is lost, copy it to another one.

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
- `mkdir` fails if there is a `before-restore` already: look at it and remove it first.
- On a new machine: put `server.key` back into `web/secrets/prod/server-key/` too (mode 600), before the first start.
- Accounts and the list of people are as they were then: someone taken off since is back. Go through **Settings > People**.
- Look at a few chats, then remove `before-restore` from the volume.
