#!/usr/bin/env python3
"""Minimaler Client für die (inoffizielle) Choosy-API.

Liest CHOOSY_USERNAME / CHOOSY_PASSWORD aus .env, meldet sich über Firebase an
und ruft Endpunkte von https://api.choosy-app.com auf.

Aufruf:
    python3 choosy_api.py list                         # Einkaufslisten lesbar ausgeben
    python3 choosy_api.py GET /v5/groceries [ausgabe.json]
"""
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

FIREBASE_API_KEY = "AIzaSyDclyQbXk5CI9pBKEBn1n9LrBj58oxeKzs"  # aus der APK (resources.arsc)
API_BASE = "https://api.choosy-app.com"
USER_AGENT = "choosy_to_bmap/0.1"


def load_env(path=None, prefix="CHOOSY_"):
    """Liest .env aus dem Projektverzeichnis (eine Ebene über tools/)."""
    path = path or Path(__file__).resolve().parent.parent / ".env"
    env = {}
    if path.exists():
        for line in path.read_text().splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip().strip('"').strip("'")
    env.update({k: v for k, v in os.environ.items() if k.startswith(prefix)})
    return env


def http(method, url, body=None, headers=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("User-Agent", USER_AGENT)
    req.add_header("Accept", "application/json")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            raw = r.read()
            status = r.status
    except urllib.error.HTTPError as e:
        raw = e.read()
        status = e.code
    try:
        return status, json.loads(raw) if raw else None
    except ValueError:
        return status, raw.decode(errors="replace")


def firebase_login(email, password):
    status, data = http(
        "POST",
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={FIREBASE_API_KEY}",
        {"email": email, "password": password, "returnSecureToken": True},
        {"X-Android-Package": "de.choosy.app"},
    )
    if status != 200:
        msg = data.get("error", {}).get("message") if isinstance(data, dict) else data
        raise SystemExit(f"Firebase-Login fehlgeschlagen ({status}): {msg}")
    return data["idToken"]


class Choosy:
    def __init__(self):
        env = load_env()
        self.token = firebase_login(env["CHOOSY_USERNAME"], env["CHOOSY_PASSWORD"])

    def request(self, method, path, body=None):
        return http(method, API_BASE + path, body, {"Authorization": f"Bearer {self.token}"})

    def products(self, product_ids):
        """Produktdetails (Name, Kategorie, Einheiten-Umrechnung) per ID.

        Wichtig: Der Body-Key muss exakt "product_ids" heißen, sonst liefert der
        Server stillschweigend den Anfang des kompletten Katalogs.
        """
        status, data = self.request("PUT", "/v3.1/products/sync", {"product_ids": sorted(set(product_ids))})
        if status != 200:
            raise RuntimeError(f"products/sync: {status} {data}")
        return {x["product"]["id"]: x["product"] for x in data["items"] if "product" in x}

    def shopping_lists(self):
        """Offene Einkaufslisten ("shopping trips") mit aufgelösten Artikelnamen."""
        status, data = self.request("GET", "/v5/groceries")
        if status != 200:
            raise RuntimeError(f"groceries: {status} {data}")
        items = [i for i in data["grocery_items"] if not i.get("deleted_at")]
        prods = self.products(i["product_id"] for i in items if i.get("product_id"))
        lists = []
        for trip in data["shopping_trips"]:
            entries = []
            for i in items:
                if i["shopping_trip_id"] != trip["id"]:
                    continue
                prod = prods.get(i.get("product_id"), {})
                amount = i.get("shopping_amount") or {}
                entries.append({
                    "name": i.get("custom_name") or prod.get("name_de") or "?",
                    "value": amount.get("value"),
                    "unit": (amount.get("unit") or {}).get("code"),
                    "category": prod.get("category"),
                    "shopped": bool(i.get("shopped_at")),
                })
            lists.append({
                "id": trip["id"],
                "name": trip.get("custom_name") or trip.get("name"),
                "date": trip.get("shopping_date"),
                "retailer": (trip.get("retailer") or {}).get("name"),
                "status": trip.get("status"),
                "items": entries,
            })
        return lists


if __name__ == "__main__":
    if sys.argv[1] == "list":
        for sl in Choosy().shopping_lists():
            print(f"\n## {sl['name'] or 'Einkauf'} am {sl['date']} ({sl['retailer']}, {sl['status']})")
            for e in sl["items"]:
                mark = "x" if e["shopped"] else " "
                print(f"  [{mark}] {e['name']}: {e['value']:g} {e['unit']}")
        sys.exit()
    method, path = sys.argv[1].upper(), sys.argv[2]
    status, data = Choosy().request(method, path)
    out = json.dumps(data, indent=2, ensure_ascii=False)
    if len(sys.argv) > 3:
        Path(sys.argv[3]).write_text(out)
        print(f"{status} -> {sys.argv[3]} ({len(out)} Zeichen)")
    else:
        print(status)
        print(out)
