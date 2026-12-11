import base64,io,unittest,wave
from unittest.mock import patch
from voice import SpeechInput,SpeechOutput,transcribe,synthesize,generate
from urllib.error import HTTPError
from discovery_errors import DiscoveryError

class VoiceTests(unittest.TestCase):
    @patch.dict('os.environ',{'GEMINI_API_KEY':'unit-test-key'})
    @patch('voice.time.sleep')
    @patch('voice.urlopen')
    def test_transient_voice_error_retries_without_exposing_upstream_body(self,urlopen,sleep):
        urlopen.side_effect=[HTTPError('https://provider.invalid',503,'unavailable',{},io.BytesIO(b'private upstream error')),io.BytesIO(b'{"ok":true}')]
        self.assertEqual(generate('test-model',{}),{'ok':True});self.assertEqual(urlopen.call_count,2)
    def test_reject_invalid_and_long_audio(self):
        with self.assertRaises(DiscoveryError):transcribe(SpeechInput(audio='invalid'))
        output=io.BytesIO()
        with wave.open(output,'wb') as wav:wav.setnchannels(1);wav.setsampwidth(2);wav.setframerate(16000);wav.writeframes(b'\0\0'*16000*21)
        with self.assertRaises(DiscoveryError):transcribe(SpeechInput(audio=base64.b64encode(output.getvalue()).decode()))
    @patch('voice.generate')
    def test_pcm_wrapped_as_playable_wav(self,generate):
        generate.return_value={'candidates':[{'content':{'parts':[{'inlineData':{'mimeType':'audio/L16;codec=pcm;rate=24000','data':base64.b64encode(b'\0\0'*2400).decode()}}]}}]}
        result=synthesize(SpeechOutput(text='Hello'))
        with wave.open(io.BytesIO(result),'rb') as wav:self.assertEqual(wav.getframerate(),24000);self.assertEqual(wav.getnframes(),2400)
if __name__=='__main__':unittest.main()
