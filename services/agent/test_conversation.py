import unittest
from unittest.mock import patch
from conversation import ChatRequest,EvidenceSource,ProposedAnswer,Verification,contextual_answer,gemini_json
from discovery_errors import DiscoveryError


SOURCE=EvidenceSource(id='page-1',kind='product_page',label='Acme features',url='https://example.com/features',text='Acme provides project boards. Team members can assign tasks and track project progress.',capturedAt='2026-12-11T00:00:00Z')
def claim(text='Acme provides project boards.',quote='Acme provides project boards.',source='page-1'):
    return {'text':text,'citations':[{'sourceId':source,'quote':quote}]}
def proposed(claims,status='supported'):
    return ProposedAnswer(status=status,claims=claims,requiresHuman=status!='supported')


class ConversationTests(unittest.TestCase):
    def request(self,question='Does Acme have project boards?'):
        return ChatRequest(question=question,productName='Acme',sources=[SOURCE])

    def test_supported_answer_has_literal_citation_and_entailment_check(self):
        with patch('conversation.gemini_json',side_effect=[proposed([claim()]),Verification(verdicts=[{'index':0,'entailed':True}])]) as model:
            result=contextual_answer(self.request())
        self.assertEqual(model.call_count,2)
        self.assertEqual(result['status'],'supported')
        self.assertEqual(result['claims'][0]['citations'][0]['sourceId'],'page-1')

    def test_invented_quote_or_source_never_reaches_answer(self):
        for value in [claim(quote='Supports Salesforce CRM integration.'),claim(source='made-up')]:
            with self.subTest(value=value),patch('conversation.gemini_json',return_value=proposed([value])) as model:
                result=contextual_answer(self.request())
                self.assertEqual(result['status'],'unsupported');self.assertEqual(result['claims'],[])
                self.assertEqual(model.call_count,1)

    def test_real_quote_cannot_justify_unrelated_capability(self):
        with patch('conversation.gemini_json',side_effect=[proposed([claim(text='Acme supports Salesforce CRM integration.')]),Verification(verdicts=[{'index':0,'entailed':False}])]):
            result=contextual_answer(self.request('Does it integrate with Salesforce?'))
        self.assertEqual(result['status'],'unsupported');self.assertTrue(result['requiresHuman'])
        self.assertNotIn('supports Salesforce',result['message'])

    def test_partial_answer_discards_unsupported_claims(self):
        with patch('conversation.gemini_json',side_effect=[proposed([claim(),claim(text='It guarantees 100% uptime.')]),Verification(verdicts=[{'index':0,'entailed':True},{'index':1,'entailed':False}])]):
            result=contextual_answer(self.request())
        self.assertEqual(result['status'],'partial');self.assertEqual(len(result['claims']),1)
        self.assertNotIn('100%',result['message'])

    def test_no_evidence_never_calls_model_or_invents_product_facts(self):
        with patch('conversation.gemini_json') as model:
            result=contextual_answer(ChatRequest(question='What are your prices?',productName='Unknown'))
        model.assert_not_called();self.assertEqual(result['status'],'unsupported')

    def test_incomplete_verification_fails_closed(self):
        with patch('conversation.gemini_json',side_effect=[proposed([claim()]),Verification(verdicts=[])]):
            with self.assertRaises(DiscoveryError):contextual_answer(self.request())

    def test_service_failure_is_not_presented_as_a_product_answer(self):
        with patch('conversation.gemini_json',side_effect=DiscoveryError('Gemini quota reached.',502)):
            with self.assertRaisesRegex(DiscoveryError,'quota'):contextual_answer(self.request())

    def test_malformed_structured_output_retries_once_without_weakening_schema(self):
        import json
        values=[{'status':'supported','claims':[claim(quote='short')],'requiresHuman':False},{'status':'supported','claims':[claim()],'requiresHuman':False}]
        class Response:
            def __init__(self,value):self.value=value
            def __enter__(self):return self
            def __exit__(self,*args):pass
            def read(self,*args):return json.dumps({'candidates':[{'finishReason':'STOP','content':{'parts':[{'text':json.dumps(self.value)}]}}]}).encode()
        with patch.dict('os.environ',{'GEMINI_API_KEY':'test-key'}),patch('conversation.time.sleep'),patch('conversation.urlopen',side_effect=[Response(value) for value in values]) as request:
            result=gemini_json('Only grounded facts',{},ProposedAnswer)
        self.assertEqual(request.call_count,2);self.assertEqual(result.claims[0].citations[0].quote,'Acme provides project boards.')
