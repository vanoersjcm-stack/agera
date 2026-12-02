-- HUR-03: retention defaults signed off by Hans (2 Dec 2026). Rules nobody has edited yet (updated_by IS NULL)
-- take the new defaults; edited rules stay as they are. New organisations get them from IdmsService.
UPDATE retention_policies p
   SET worm_retention_years = d.years, auto_purge_days = d.purge_days, erasure_mode = d.mode
  FROM (VALUES
        ('invoice',         10, NULL::int, 'pseudonymize'),
        ('financial_plan',  10, NULL::int, 'pseudonymize'),
        ('agreement',        7, NULL::int, 'hard_delete'),
        ('office_doc',       7, NULL::int, 'hard_delete'),
        ('visit_report',     7, 2557,      'hard_delete'),
        ('survey_response',  7, 2557,      'hard_delete')
       ) AS d(document_class, years, purge_days, mode)
 WHERE p.document_class = d.document_class
   AND p.updated_by IS NULL;
