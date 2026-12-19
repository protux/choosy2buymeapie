#!/usr/bin/env python3
"""Minimaler Client für die (inoffizielle) Buy-Me-a-Pie-API.

Die API wird auch von der Web-App https://app.buymeapie.com verwendet.
Anmeldung: HTTP Basic mit BMAP_USERNAME:BMAP_PIN aus .env.

Aufruf:
    python3 bmap_api.py lists                  # Listen anzeigen
    python3 bmap_api.py items <list_id>        # Artikel einer Liste anzeigen
"""
import base64
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from choosy_api import http, load_env  # noqa: E402

API_BASE = "https://api.buymeapie.com"


class BuyMeAPie:
    def __init__(self):
        env = load_env(prefix="BMAP_")
        creds = f"{env['BMAP_USERNAME']}:{env['BMAP_PIN']}".encode()
        self.auth = {"Authorization": "Basic " + base64.b64encode(creds).decode()}
        status, data = self.request("GET", "/bauth")
        if status != 200:
            raise SystemExit(f"Buy-Me-a-Pie-Login fehlgeschlagen ({status}): {data}")

    def request(self, method, path, body=None):
        return http(method, API_BASE + path, body, self.auth)

    def _ok(self, status, data, what):
        if status not in (200, 201, 204):
            raise RuntimeError(f"{what}: {status} {data}")
        return data

    def lists(self):
        return self._ok(*self.request("GET", "/lists"), "lists")

    def items(self, list_id, include_deleted=False):
        # Gelöschte Artikel bleiben serverseitig mit "deleted": true erhalten.
        items = self._ok(*self.request("GET", f"/lists/{list_id}/items"), "items")
        return items if include_deleted else [i for i in items if not i.get("deleted")]

    def create_list(self, name):
        body = {"name": name, "items_purchased": 0, "items_not_purchased": 0}
        return self._ok(*self.request("POST", "/lists", body), "create_list")

    def add_item(self, list_id, title, amount="", is_purchased=False):
        body = {"title": title, "amount": amount, "is_purchased": is_purchased}
        return self._ok(*self.request("POST", f"/lists/{list_id}/items", body), "add_item")

    def delete_item(self, list_id, item_id):
        return self._ok(*self.request("DELETE", f"/lists/{list_id}/items/{item_id}"), "delete_item")


if __name__ == "__main__":
    import json

    bmap = BuyMeAPie()
    if sys.argv[1] == "lists":
        print(json.dumps(bmap.lists(), indent=2, ensure_ascii=False))
    elif sys.argv[1] == "items":
        print(json.dumps(bmap.items(sys.argv[2]), indent=2, ensure_ascii=False))
