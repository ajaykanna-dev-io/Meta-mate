"""A crawl-only egress proxy. DNS is validated and connections use the checked IP.

This prevents localhost/private-network requests, including redirects, scripts,
subresources and DNS rebinding. CONNECT TLS stays end-to-end with Chromium.
"""
import asyncio
import ipaddress
import socket
import time
from contextlib import asynccontextmanager
from urllib.parse import urlsplit

from discovery_errors import DiscoveryError


def validate_url(value):
    try:
        parsed = urlsplit(value)
        if len(value) > 2000 or parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password:
            raise ValueError()
        if parsed.port not in (None, 80 if parsed.scheme == "http" else 443):
            raise ValueError()
        host = parsed.hostname.lower().rstrip(".")
        if host == "localhost" or host.endswith((".localhost", ".local", ".internal", ".invalid", ".test")):
            raise ValueError()
        try:
            address = ipaddress.ip_address(host)
            if not address.is_global:
                raise ValueError()
        except ValueError:
            if ":" in host or host.replace(".", "").isdigit() or "." not in host:
                raise ValueError()
        return parsed._replace(fragment="").geturl()
    except (ValueError, TypeError, AttributeError):
        raise DiscoveryError("Use a public HTTP or HTTPS website URL without credentials or custom ports.") from None


async def resolve_public(host, port):
    try:
        records = await asyncio.wait_for(asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM), 5)
    except (OSError, asyncio.TimeoutError):
        raise DiscoveryError("The website hostname could not be resolved.") from None
    addresses = list(dict.fromkeys(record[4][0] for record in records))
    if not addresses or any(not ipaddress.ip_address(address).is_global or (ipaddress.ip_address(address).ipv4_mapped is not None and not ipaddress.ip_address(address).ipv4_mapped.is_global) for address in addresses if isinstance(ipaddress.ip_address(address), ipaddress.IPv6Address)):
        raise DiscoveryError("The website resolves to a private or restricted network address.")
    if any(not ipaddress.ip_address(address).is_global for address in addresses):
        raise DiscoveryError("The website resolves to a private or restricted network address.")
    return sorted(addresses, key=lambda address: ":" in address)


class CrawlProxy:
    def __init__(self, resolver=resolve_public, max_bytes=40*1024*1024):
        self.resolver = resolver
        self.connections = set()
        self.tasks = set()
        self.bytes = 0
        self.max_bytes = max_bytes
        self.limit_reached = False
        self._dns_cache: dict[tuple[str, int], tuple[float, list[str]]] = {}

    async def handle(self, reader, writer):
        task = asyncio.current_task()
        self.tasks.add(task)
        self.connections.add(writer)
        upstream = None
        try:
            header = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), 10)
            if len(header) > 32768:
                return
            lines = header.decode("latin-1").split("\r\n")
            method, target, _ = lines[0].split(" ", 2)
            if method == "CONNECT":
                host, port_text = target.rsplit(":", 1)
                host = host.strip("[]")
                port = int(port_text)
                if port not in (80, 443):
                    return
            elif method in ("GET", "HEAD"):
                parsed = urlsplit(validate_url(target))
                if parsed.scheme != "http":
                    return
                host, port = parsed.hostname, 80
            else:
                return
            now = time.monotonic()
            cached = self._dns_cache.get((host, port))
            if cached and cached[0] > now:
                addresses = cached[1]
            else:
                addresses = await self.resolver(host, port)
                self._dns_cache[(host, port)] = (now + 60.0, addresses)
            for address in addresses:
                try:
                    # Numeric address: no second DNS lookup / rebinding window.
                    remote_reader, upstream = await asyncio.wait_for(asyncio.open_connection(address, port), 8)
                    break
                except (OSError, asyncio.TimeoutError):
                    continue
            if upstream is None:
                return
            self.connections.add(upstream)
            if method == "CONNECT":
                writer.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                await writer.drain()
            else:
                path = parsed.path or "/"
                if parsed.query:
                    path += "?" + parsed.query
                # A single request per connection; browser owns redirect handling.
                forwarded = [line for line in lines[1:] if line and line.split(":", 1)[0].lower() not in ("connection", "proxy-connection", "proxy-authorization", "content-length", "transfer-encoding", "host")]
                request = f"{method} {path} HTTP/1.1\r\nHost: {host}\r\n" + "\r\n".join(forwarded) + "\r\nConnection: close\r\n\r\n"
                upstream.write(request.encode("latin-1"))
                await upstream.drain()

            async def copy(source, destination):
                while block := await source.read(32768):
                    self.bytes += len(block)
                    if self.bytes > self.max_bytes:
                        self.limit_reached = True
                        raise DiscoveryError("The website exceeded the discovery download limit.")
                    destination.write(block)
                    await destination.drain()

            copies = [asyncio.create_task(copy(reader, upstream)), asyncio.create_task(copy(remote_reader, writer))]
            try:
                await asyncio.wait(copies, timeout=25, return_when=asyncio.FIRST_COMPLETED)
            finally:
                for copy_task in copies:
                    copy_task.cancel()
                await asyncio.gather(*copies, return_exceptions=True)
        except (OSError, ValueError, asyncio.TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, DiscoveryError):
            pass
        finally:
            for connection in (writer, upstream):
                if connection:
                    connection.close()
                    self.connections.discard(connection)
            self.tasks.discard(task)


@asynccontextmanager
async def public_proxy(resolver=resolve_public, *, max_bytes=40*1024*1024, stats=None):
    proxy = CrawlProxy(resolver,max_bytes=max_bytes)
    if stats is not None:stats['proxy']=proxy
    server = await asyncio.start_server(proxy.handle, "127.0.0.1", 0)
    try:
        yield f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}"
    finally:
        server.close()
        await server.wait_closed()
        for connection in list(proxy.connections):
            connection.close()
        for task in list(proxy.tasks):
            task.cancel()
        await asyncio.gather(*list(proxy.tasks), return_exceptions=True)
