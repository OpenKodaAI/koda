# koda-relay

Carries the encrypted connection between your phone and Koda on your computer at home, when neither
can reach the other. It runs on a machine with a public name, for example a small VPS.

The relay cannot read what your phone and Koda say to each other. It sees when they talk and how
much. It serves the app of the phone, so you trust the machine it runs on with that. If you switch
on **Receive webhooks through the relay**, it can also read the webhooks that it carries.

## Start it

Koda shows the id of your room in **Settings > Remote access**. The relay serves only the rooms
that you name.

```bash
# With its own certificate, from a public authority
koda-relay --room <id> --tls-cert fullchain.pem --tls-key privkey.pem

# Behind a reverse proxy on the same machine, which has the certificate
koda-relay --room <id> --behind-proxy --port 8443
```

`koda-relay --help` lists every option. It needs Node 24 and has nothing to install.

With Docker, in this folder:

```bash
docker build -t koda-relay .
docker run --read-only -p 443:8443 -v /etc/koda-relay:/tls:ro koda-relay \
  --room <id> --port 8443 --tls-cert /tls/fullchain.pem --tls-key /tls/privkey.pem
```

Behind a proxy use `--network host` in place of `-p`.

## Behind a proxy

The relay listens on 127.0.0.1 only, so the proxy runs on the same machine. It has to pass on `Host` with
its port, `Origin` and WebSockets, set `X-Forwarded-For`, and allow a connection to be quiet for 60
seconds. Bodies are up to 1 MiB. With one of these two in front, `koda-relay --room <id> --behind-proxy`
needs nothing else.

The address of a webhook is a secret, and a proxy writes addresses to its log: nginx every one, and both of
them those that fail. These settings turn that off.

Caddy, which gets the certificate itself:

```caddyfile
{
    log default {
        exclude http.log.error
    }
}

relay.example.com {
    reverse_proxy 127.0.0.1:8443
}
```

nginx:

```nginx
map $http_upgrade $relay_connection {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    server_name relay.example.com;
    ssl_certificate     /etc/koda-relay/fullchain.pem;
    ssl_certificate_key /etc/koda-relay/privkey.pem;
    access_log off;
    error_log /var/log/nginx/error.log crit;
    client_max_body_size 1m;

    location / {
        proxy_pass http://127.0.0.1:8443;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $relay_connection;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 75s;
        proxy_send_timeout 75s;
    }
}
```

## What it keeps

Nothing on disk. Its output has counts, for example how many devices connected in the last minute,
and no address, path, header or content. `SIGHUP` reads a renewed certificate, and `SIGTERM` ends it:
the phone and Koda come back by themselves.
