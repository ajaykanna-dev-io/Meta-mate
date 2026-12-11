"""Explicit provider smoke check. Prints no credentials or raw audio."""
import base64,json
from pathlib import Path
from dotenv import load_dotenv
from voice import synthesize,transcribe,SpeechOutput,SpeechInput
load_dotenv(Path(__file__).with_name('.env'))
audio=synthesize(SpeechOutput(text='Welcome to MetaMate. Please show me the product dashboard.'))
result=transcribe(SpeechInput(audio=base64.b64encode(audio).decode()))
assert 'metamate' in result['transcript'].lower() or 'dashboard' in result['transcript'].lower(),result
print(json.dumps({'audioBytes':len(audio),'transcript':result['transcript'],'providerRoundTrip':'passed'}))
