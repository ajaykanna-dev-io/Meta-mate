"""Live smoke check: python smoke_discovery.py https://example.com output.json"""
import asyncio
import json
import sys
from pathlib import Path
from dotenv import load_dotenv
from knowledge import discover_product
from discovery_errors import DiscoveryError

load_dotenv(Path(__file__).with_name('.env'))
try:
    knowledge = asyncio.run(discover_product(sys.argv[1]))
    destination = Path(sys.argv[2])
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(knowledge, indent=2), encoding='utf-8')
    print(json.dumps({"productName": knowledge['productName'], "pages": len(knowledge['pages']), "features": len(knowledge['features']), "workflows": len(knowledge['workflows']), "model": knowledge['model'], "saved": str(destination)}))
except DiscoveryError as error:
    print(str(error))
    sys.exit(1)
