# Server Hardening Checklist

> Checklist for production VPS. Reference: [`PLAN.md`](../PLAN.md) §7.5.

Run the commands in order. Each step is idempotent or includes a "skip if already done" note.

## 0. Pre-flight

- [ ] VPS provisioned (Ubuntu 24.04 LTS recommended, 2 vCPU / 2 GB RAM minimum).
- [ ] SSH key copied to `~/.ssh/authorized_keys`.
- [ ] DNS A record for your domain (e.g. `redes.tudominio.com`) pointing to the VPS public IP.
- [ ] Time zone set: `sudo timedatectl set-timezone America/Argentina/Buenos_Aires`.

## 1. System updates

```bash
sudo apt update && sudo apt -y upgrade
sudo apt install -y unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades
```

## 2. SSH hardening

```bash
sudo cp /etc/ssh/sshd_config /etc/ssh/sshd_config.bak
sudo sed -i 's/^#\?Port .*/Port 2222/' /etc/ssh/sshd_config
sudo sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/' /etc/ssh/sshd_config
sudo sed -i 's/^#\?PermitRootLogin .*/PermitRootLogin prohibit-password/' /etc/ssh/sshd_config
echo "AllowUsers $(whoami)" | sudo tee -a /etc/ssh/sshd_config
sudo systemctl restart ssh
```

After this, the new SSH port is **2222**. Update your `~/.ssh/config` to use it.

## 3. Firewall (ufw)

```bash
sudo apt install -y ufw
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 2222/tcp   # custom SSH port
sudo ufw allow 80/tcp     # HTTP → Caddy redirects to HTTPS
sudo ufw allow 443/tcp    # HTTPS → Caddy
sudo ufw enable
sudo ufw status verbose
```

**Important**: do NOT open 5432 (Postgres), 6379 (Redis), 9000/9001 (MinIO), 3000 (backend) or 5173 (frontend). Those stay on the internal Docker network.

## 4. fail2ban

```bash
sudo apt install -y fail2ban
sudo tee /etc/fail2ban/jail.local >/dev/null <<'EOF'
[sshd]
enabled = true
port = 2222
filter = sshd
logpath = /var/log/auth.log
maxretry = 3
bantime = 3600
EOF
sudo systemctl restart fail2ban
sudo fail2ban-client status sshd
```

## 5. Docker

```bash
# Install
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker "$USER"
# Log out and back in for group to take effect.

# Daemon hardening
sudo mkdir -p /etc/docker
sudo tee /etc/docker/daemon.json >/dev/null <<'EOF'
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" },
  "userland-proxy": false,
  "no-new-privileges": true,
  "live-restore": true
}
EOF
sudo systemctl restart docker
```

## 6. Clone and install the app

```bash
cd ~
git clone https://github.com/DiegoMinetti/AdministradorDeRedes.git
cd AdministradorDeRedes
./scripts/install.sh
```

Set `CADDY_DOMAIN` in `.env` to your domain before running `install.sh`. The Caddy image in this repo does plain HTTP only; for HTTPS, swap the image for `caddy:2-builder` with a `Caddyfile` that uses the `dns-cloudflare` plugin (Phase 10 hardening).

## 7. Backups

Add a cron job to dump Postgres daily, encrypt with GPG, and sync to Backblaze B2 / S3.

```bash
mkdir -p ~/.backups
chmod 700 ~/.backups

# GPG key — generate one if you don't have it
gpg --batch --gen-key <<'EOF'
%no-protection
Key-Type: RSA
Key-Length: 4096
Name-Real: Backup encryption
Name-Email: backup@tudominio.com
Expire-Date: 0
%commit
EOF

# Script
cat > ~/backup.sh <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
cd ~/AdministradorDeRedes
source .env
TS=$(date -u +%Y%m%dT%H%M%SZ)
docker compose exec -T postgres pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" \
  | gpg --batch --yes --recipient backup@tudominio.com --encrypt \
  > ~/.backups/db-$TS.sql.gpg
# Optional: rclone sync to B2 / S3
rclone copy ~/.backups/db-$TS.sql.gpg b2:my-bucket/adr-backups/
# Retention
find ~/.backups -name 'db-*.sql.gpg' -mtime +30 -delete
EOF
chmod +x ~/backup.sh

# Cron at 03:00 UTC daily
(crontab -l 2>/dev/null; echo "0 3 * * * /root/backup.sh >/var/log/adr-backup.log 2>&1") | crontab -
```

**Test the restore monthly**:

```bash
gpg --decrypt ~/.backups/db-<ts>.sql.gpg | head -50
```

## 8. Monitoring

- [ ] Create a free UptimeRobot monitor pointing to `https://your.domain/api/ready` (expect 200).
- [ ] Create an email alert for `https://your.domain` and `https://your.domain/api/health`.
- [ ] Add a disk-usage check (cron + email if > 85%):

```bash
(crontab -l 2>/dev/null; echo "*/30 * * * * [ \$(df / | tail -1 | awk '{print \$5}' | tr -d '%') -gt 85 ] && echo 'Disk > 85%' | mail -s 'ADR Disk Alert' tu@correo.com") | crontab -
```

## 9. What to do if compromised

1. Take a snapshot of the VPS before doing anything else.
2. Rotate all secrets: `ENCRYPTION_KEY`, `POSTGRES_PASSWORD`, `MINIO_ROOT_PASSWORD`, Meta app secret, all user passwords, all API keys.
3. Revoke Instagram OAuth tokens for all connected accounts (Meta App dashboard → remove user).
4. Review `audit_event` for suspicious activity.
5. Restore from backup if the DB is suspected tampered.
6. Consider rotating the VPS entirely if root access was gained.

## 10. Document changes

Keep a `CHANGELOG.md` in this repo. Note any deviation from this checklist with the date and reason.
