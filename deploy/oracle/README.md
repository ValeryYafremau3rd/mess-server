# Oracle Cloud deployment

This is a separate, single-VM deployment for a **fresh database**, using Docker
Compose, Caddy HTTPS, and the existing Kong routes/JWT enforcement. Run commands
below from `mess-server`. The development `docker-compose.yaml` is unchanged.
This stack is not highly available; a VM failure interrupts all services.

## 1. Prepare OCI

- Create an Ubuntu 24.04 **x86-64** Compute VM. Start with approximately 4 vCPUs,
  16 GB RAM and 100 GB of disk; measure usage and resize as needed. ARM deployment
  has not been validated. Do not assume a small free-tier VM can run this stack.
- Give it a reserved public IP, public subnet, internet gateway and default route.
- Allow TCP 80 and 443 through the OCI NSG/security list and host firewall. Allow
  TCP 22 only from your administration IP. No database or application ports need
  ingress rules. Check IPv6 rules too if you enable IPv6.
- Point an API domain's DNS A record at the public IP. Remove any stale AAAA
  record. Caddy needs inbound 80/443 for certificate issuance and renewal.
- Install Docker Engine and the Docker Compose v2 plugin using the official
  Ubuntu instructions. Enable Docker at boot. Docker access grants root-level
  control; restrict membership of the docker group.
- Install Node.js 22.12+ to run the one-time configuration generator, and copy
  this server directory to the VM without local `.env`, `node_modules`, or data.

Set Elasticsearch's host requirement:

```sh
echo 'vm.max_map_count=262144' | sudo tee /etc/sysctl.d/99-mess.conf
sudo sysctl --system
```

## 2. Generate private configuration

```sh
chmod 700 deploy/oracle
node deploy/oracle/prepare.mjs api.example.com admin@example.com
```

This generates ignored `deploy/oracle/.env` and `kong.generated.yml` with random
credentials. It refuses to overwrite either file. Keep both in secure backups;
do not commit them. The Kong file must be readable by the container UID, so its
parent directory is restricted on the host. Do not change only one copy of the
JWT secret: Kong and the application must agree. Database credentials are applied
only when their volumes are first initialized; editing `.env` does not rotate
existing database users.

## 3. Build and initialize

Use this standalone Compose file, not an override of the development file:

```sh
docker compose --env-file deploy/oracle/.env -f deploy/oracle/compose.yaml config --quiet
docker compose --env-file deploy/oracle/.env -f deploy/oracle/compose.yaml build
docker compose --env-file deploy/oracle/.env -f deploy/oracle/compose.yaml up -d db mongodb redis elasticsearch
docker compose --env-file deploy/oracle/.env -f deploy/oracle/compose.yaml run --rm schema-init
docker compose --env-file deploy/oracle/.env -f deploy/oracle/compose.yaml up -d
docker compose --env-file deploy/oracle/.env -f deploy/oracle/compose.yaml ps
```

`schema-init` explicitly synchronizes the current TypeORM entities. **Use it only
for initial setup of an empty database.** Production startup disables automatic
synchronization. There are no versioned migrations yet; before later schema
changes, create and review a TypeORM migration, back up the database, and run it
as a separate operator step. Do not reuse schema-init as an upgrade command.

Do not attach old MongoDB 4.4 or development PostgreSQL volumes to this stack.
Existing data requires a separately planned, tested export/import and supported
MongoDB upgrade path. Production volumes use a distinct Compose project name.

## 4. Verify and connect clients

```sh
docker compose --env-file deploy/oracle/.env -f deploy/oracle/compose.yaml logs --tail=100
curl -i https://api.example.com/graphql
```

An unauthenticated GraphQL request should return a Kong authentication error,
not data. Then test account creation, authenticated requests, GraphQL search,
two-client Socket.IO messaging, image upload/download, and service restart with
data retained. Verify external access to ports 3000, 5432, 6379, 9200 and 27017 is
blocked. Infrastructure health checks gate startup; they do not prove the full
application works or automatically restart an unhealthy process.

Build clients with these values:

```dotenv
EXPO_PUBLIC_REST_API_URL=https://api.example.com
EXPO_PUBLIC_GRAPHQL_API_URL=https://api.example.com/graphql
EXPO_PUBLIC_WEBSOCKET_API_URL=https://api.example.com
EXPO_PUBLIC_WEBSOCKET_PATH=/websocket/socket.io/
EXPO_PUBLIC_FILE_API_URL=https://api.example.com
```

Clear any client development host override. No credentials belong in client
environment variables. This stack deploys the server only.

## Operations and backups

All services restart unless explicitly stopped; Docker must start at boot.
Container logs rotate. Monitor VM disk/RAM, certificate renewal, container exits,
database health, and error rates. Alerts require a separate monitoring setup.
Redis and Elasticsearch are unauthenticated within the private Docker network;
only Caddy publishes host ports. Do not attach untrusted containers to this network.

Before upgrades, stop application writes and take a consistent backup of all data
volumes and both generated configuration files. A simple initial strategy is to
stop this stack (without `-v`), create an OCI boot/block-volume backup covering the
Docker data directory, then start the stack again. Verify the backup includes all
attached storage. Store copies off the VM and practice restoring into an isolated
VM. Backups contain sensitive data and may retain records beyond the app's normal
expiry, so restrict access and set a deliberate backup retention policy.

Never run `docker compose down -v` against production: it deletes data volumes.
Pin and review image updates; this configuration pins release tags but not immutable
digests. A rollback of an image does not undo database changes.

## References

- [OCI public subnet and internet gateway](https://docs.oracle.com/en-us/iaas/Content/Compute/Tasks/quick-action-internet-gateway.htm)
- [Docker Engine on Ubuntu](https://docs.docker.com/engine/install/ubuntu/)
- [Compose readiness dependencies](https://docs.docker.com/compose/how-tos/startup-order/)
- [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https)
- [Caddy reverse proxy and WebSockets](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)
