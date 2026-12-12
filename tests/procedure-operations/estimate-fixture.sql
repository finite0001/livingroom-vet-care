-- Requires fixture.sql. Synthetic products and documents in a rollback-only database.
create function pg_temp.linked_estimate() returns uuid language plpgsql as $$
declare
  actor uuid := pg_temp.proc_id('actor');
  product public.catalog_products;
  review uuid := gen_random_uuid();
  root uuid := gen_random_uuid();
  line uuid := gen_random_uuid();
  receipt jsonb;
begin
  product := public.save_catalog_product(null, null, 'Test service', 'service', '', 'visit', 1234, true);
  perform public.save_procedure_billing_review(actor, review, pg_temp.proc_id('procedure'), 1, null,
    'service', product.id, product.version, 'Synthetic review');
  receipt := public.procedure_estimate_draft(actor, 'save', gen_random_uuid(),
    jsonb_build_object('estimate_id', root, 'client_id', pg_temp.proc_id('client'),
      'pet_id', pg_temp.proc_id('pet'), 'expected_version', null,
      'fields', jsonb_build_object('title', 'Test estimate', 'notes', '', 'terms', 'Test terms',
        'accept_by', (current_date + 30)::text, 'lines', jsonb_build_array(jsonb_build_object(
          'id', line, 'product_id', product.id, 'product_version', product.version, 'kind', product.kind,
          'description', product.name, 'unit', product.unit, 'quantity', '1',
          'pricing', jsonb_build_object('kind', 'unit', 'unit_price_cents', product.unit_price_cents::text),
          'pricing_reason', null)))),
    jsonb_build_object('appointment_id', pg_temp.proc_id('appointment'), 'appointment_version', 1,
      'encounter_id', pg_temp.proc_id('encounter'), 'procedure_id', pg_temp.proc_id('procedure'),
      'procedure_version', 1, 'review_id', review, 'line_id', line));
  assert receipt#>>'{result,result,id}' = root::text and receipt#>>'{result,result,total_cents}' = '1234';
  return root;
end
$$;

create function pg_temp.publish_procedure_estimate(root uuid, rev integer, choice text)
returns uuid language plpgsql as $$
declare
  actor uuid := pg_temp.proc_id('actor');
  client uuid := pg_temp.proc_id('client');
  preview jsonb := public.preview_native_estimate_publication(root, client, rev);
  prep uuid := gen_random_uuid();
  publication uuid := gen_random_uuid();
  prepared jsonb;
  artifact jsonb;
  doc jsonb;
  claims text := current_setting('request.jwt.claims');
  html text := $html$<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><p>Synthetic proposal</p>$html$;
begin
  prepared := public.prepare_native_estimate_publication(prep, jsonb_build_object(
    'target', preview#>'{context,target}', 'draft_version', rev, 'expected_source_hash', preview->'source_hash',
    'expected_publication_head', preview#>'{context,publication_head}',
    'replaces_publication_id', preview#>'{context,current_publication_id}'));
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  artifact := public.capture_native_estimate_publication_artifact(prep, actor, prepared->>'content_hash', 1,
    replace(encode(convert_to(html,'UTF8'),'base64'), E'\n', ''));
  perform set_config('request.jwt.claims',claims,true);
  doc := public.publish_native_estimate(publication, jsonb_build_object(
    'target', preview#>'{context,target}', 'preparation_id', prep, 'expected_draft_version', rev,
    'expected_publication_head', preview#>'{context,publication_head}', 'expected_content_hash', prepared->'content_hash',
    'expected_artifact_hash', artifact->'sha256', 'replaces_publication_id', preview#>'{context,current_publication_id}',
    'attest_document_review', true, 'attest_pricing_review', true, 'attest_terms_review', true));
  if choice is not null then
    preview := public.preview_native_estimate_decision_grant(publication, client);
    perform public.record_native_estimate_witnessed_decision(gen_random_uuid(), jsonb_build_object(
      'decision', jsonb_build_object('binding', preview->'binding', 'grant_id', null,
        'expected_publication_head', preview->'publication_head', 'choice', choice, 'signer_name', 'Synthetic Owner',
        'signer_relationship', 'owner', 'comment', null, 'acknowledgment_version', 1,
        'attest_document_review', true, 'attest_authority', true, 'attest_choice', true),
      'witness', jsonb_build_object('channel', 'telephone',
        'occurred_at', replace(doc#>>'{result,publication,published_at}', '+00:00', 'Z'),
        'note', 'Synthetic witness', 'attest_direct_client_instruction', true)));
  end if;
  return publication;
end
$$;
