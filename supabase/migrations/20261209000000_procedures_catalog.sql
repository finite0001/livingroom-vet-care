-- Procedure catalog: the reference list of common procedures a general practice
-- hospital may offer. 'provided' is the checkbox Dr. Edler sets on the internal
-- checklist page. Promoting a provided procedure into catalog_products
-- (kind='service') for billing is a separate, later financial step — this table
-- only records the clinical/service decision and has no financial effect.
create table public.procedures (
  id uuid primary key default gen_random_uuid(),
  category text not null check (category in ('wellness','vaccines','diagnostics','urgent_care','surgery','dental','laser','euthanasia')),
  subcategory text check (subcategory is null or subcategory in ('laboratory','imaging')),
  name text not null check (length(trim(name)) between 1 and 200),
  synonyms text[] not null default '{}',
  species text not null check (species in ('dog','cat','both')),
  provided boolean not null default false,
  sort_order integer not null default 0,
  version integer not null default 1,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now(),
  unique (category, name)
);
create index procedures_category_sort_idx on public.procedures (category, sort_order, name);
alter table public.procedures enable row level security;
revoke all on public.procedures from public, anon, authenticated, service_role;
grant select on public.procedures to authenticated, service_role;
create policy "Active staff read" on public.procedures for select to authenticated using (public.is_active_staff(auth.uid()));

-- Only the 'provided' decision is mutable. Rows are a fixed reference catalog:
-- staff toggle the flag; they do not insert, rename, reorder or delete entries.
create function public.set_procedure_provided (p_id uuid, p_provided boolean, p_expected_version integer)
returns public.procedures
language plpgsql
security definer
set search_path = public
as $$
declare
  result public.procedures;
begin
  perform public.clinical_require_staff();
  if p_id is null or p_expected_version is null or p_expected_version < 1 then
    raise exception 'Procedure and version required' using errcode = '23514';
  end if;
  update public.procedures
     set provided = p_provided,
         version = version + 1,
         updated_by = auth.uid(),
         updated_at = now()
   where id = p_id and version = p_expected_version
   returning * into result;
  if not found then
    raise exception 'Procedure changed or no longer exists; reload before saving' using errcode = '40001';
  end if;
  return result;
end
$$;
revoke all on function public.set_procedure_provided(uuid, boolean, integer) from public, anon, authenticated, service_role;
grant execute on function public.set_procedure_provided(uuid, boolean, integer) to authenticated;

create trigger audit_procedures after update on public.procedures for each row execute function public.audit_trigger_fn();

insert into public.procedures (category, subcategory, name, synonyms, species, sort_order) values
  ('wellness', NULL, 'Annual Wellness Exam', array['Physical Exam', 'Wellness Examination'], 'both', 1),
  ('wellness', NULL, 'Puppy Exam', array['New Puppy Visit'], 'dog', 2),
  ('wellness', NULL, 'Kitten Exam', array['New Kitten Visit'], 'cat', 3),
  ('wellness', NULL, 'Senior / Geriatric Exam', array['Senior Wellness Exam'], 'both', 4),
  ('wellness', NULL, 'Recheck / Progress Exam', array['Follow-up Exam'], 'both', 5),
  ('wellness', NULL, 'Microchip Implantation', array['Microchipping', 'ID Chip'], 'both', 6),
  ('wellness', NULL, 'Nail Trim', array[]::text[], 'both', 7),
  ('wellness', NULL, 'Anal Gland Expression', array['Anal Sac Expression'], 'both', 8),
  ('wellness', NULL, 'Ear Cleaning (Routine)', array[]::text[], 'both', 9),
  ('wellness', NULL, 'Deworming', array['Anthelmintic Treatment', 'Intestinal Parasite Treatment'], 'both', 10),
  ('wellness', NULL, 'Nutrition / Weight Management Consultation', array['Diet Consultation'], 'both', 11),
  ('wellness', NULL, 'Behavioral Consultation', array['Behavior Assessment'], 'both', 12),
  ('wellness', NULL, 'Health Certificate', array['Travel Certificate', 'Certificate of Veterinary Inspection'], 'both', 13),
  ('vaccines', NULL, 'Rabies Vaccine (Canine)', array['Canine Rabies'], 'dog', 14),
  ('vaccines', NULL, 'Rabies Vaccine (Feline)', array['Feline Rabies'], 'cat', 15),
  ('vaccines', NULL, 'DHPP / DAPP (Distemper-Adenovirus-Parvo-Parainfluenza)', array['Distemper Combo', 'Core Canine Vaccine'], 'dog', 16),
  ('vaccines', NULL, 'Bordetella (Kennel Cough)', array['Bordetella bronchiseptica'], 'dog', 17),
  ('vaccines', NULL, 'Leptospirosis', array['Lepto'], 'dog', 18),
  ('vaccines', NULL, 'Canine Influenza (H3N8/H3N2)', array['Canine Flu', 'Dog Flu'], 'dog', 19),
  ('vaccines', NULL, 'Lyme Disease (Borrelia)', array['Lyme Vaccine'], 'dog', 20),
  ('vaccines', NULL, 'Rattlesnake Vaccine', array['Crotalus Atrox Toxoid'], 'dog', 21),
  ('vaccines', NULL, 'FVRCP (Feline Viral Rhinotracheitis-Calici-Panleukopenia)', array['Feline Distemper', 'Core Feline Vaccine'], 'cat', 22),
  ('vaccines', NULL, 'FeLV (Feline Leukemia Virus)', array['Feline Leukemia Vaccine'], 'cat', 23),
  ('diagnostics', 'laboratory', 'Complete Blood Count (CBC)', array['CBC'], 'both', 24),
  ('diagnostics', 'laboratory', 'Serum Chemistry Panel', array['Blood Chemistry', 'Organ Panel', 'Biochemistry Profile'], 'both', 25),
  ('diagnostics', 'laboratory', 'Pre-Anesthetic Panel', array['Pre-Surgical Bloodwork'], 'both', 26),
  ('diagnostics', 'laboratory', 'Electrolyte Panel', array[]::text[], 'both', 27),
  ('diagnostics', 'laboratory', 'Urinalysis', array['UA'], 'both', 28),
  ('diagnostics', 'laboratory', 'Fecal Exam (Intestinal Parasite Screen)', array['Fecal Float', 'Parasite Screen'], 'both', 29),
  ('diagnostics', 'laboratory', 'Heartworm Antigen Test', array['Heartworm Test'], 'dog', 30),
  ('diagnostics', 'laboratory', 'Tick-Borne Disease Panel (4DX)', array['4DX', 'SNAP 4DX'], 'dog', 31),
  ('diagnostics', 'laboratory', 'FeLV/FIV Combo Test', array['Feline Leukemia/FIV Test'], 'cat', 32),
  ('diagnostics', 'laboratory', 'Thyroid Panel (T4 / free T4 / TSH)', array['Thyroid Test'], 'both', 33),
  ('diagnostics', 'laboratory', 'Cushing''s Testing (ACTH Stim / Low-Dose Dex)', array['ACTH Stimulation Test', 'LDDS'], 'both', 34),
  ('diagnostics', 'laboratory', 'Blood Glucose Curve / Fructosamine', array['Glucose Curve', 'Fructosamine'], 'both', 35),
  ('diagnostics', 'laboratory', 'Pancreatic Lipase (cPL / fPL)', array['Pancreatitis Test', 'Spec cPL', 'Spec fPL'], 'both', 36),
  ('diagnostics', 'laboratory', 'Cytology (Fine Needle Aspirate)', array['FNA', 'Mass Aspirate'], 'both', 37),
  ('diagnostics', 'laboratory', 'Ear Cytology', array[]::text[], 'both', 38),
  ('diagnostics', 'laboratory', 'Skin Scrape', array['Mite Check'], 'both', 39),
  ('diagnostics', 'laboratory', 'Fungal Culture (Dermatophyte)', array['Ringworm Culture', 'DTM'], 'both', 40),
  ('diagnostics', 'laboratory', 'Bacterial Culture & Sensitivity', array['C&S', 'Culture'], 'both', 41),
  ('diagnostics', 'laboratory', 'Coagulation Profile (PT/PTT)', array['Clotting Panel'], 'both', 42),
  ('diagnostics', 'laboratory', 'Allergy Testing', array['Allergen Testing'], 'both', 43),
  ('diagnostics', 'laboratory', 'Infectious Disease PCR Panel', array['Respiratory PCR', 'GI PCR Panel'], 'both', 44),
  ('diagnostics', 'laboratory', 'Vaccine Titer Testing', array['Titer Test', 'Antibody Titer'], 'both', 45),
  ('diagnostics', 'laboratory', 'Bile Acids (Liver Function)', array['Bile Acid Test'], 'both', 46),
  ('diagnostics', 'imaging', 'Digital Radiography (X-ray)', array['Radiographs', 'X-rays'], 'both', 47),
  ('diagnostics', 'imaging', 'Abdominal Ultrasound', array['Ultrasound'], 'both', 48),
  ('diagnostics', 'imaging', 'Echocardiogram (Cardiac Ultrasound)', array['Echo', 'Cardiac Ultrasound'], 'both', 49),
  ('diagnostics', 'imaging', 'Full-Mouth Dental Radiographs', array['Dental X-rays'], 'both', 50),
  ('diagnostics', 'imaging', 'Electrocardiogram (ECG)', array['EKG'], 'both', 51),
  ('diagnostics', 'imaging', 'Blood Pressure Measurement', array['Doppler BP'], 'both', 52),
  ('urgent_care', NULL, 'Urgent Care / Sick Exam', array['Sick Visit', 'Illness Exam'], 'both', 53),
  ('urgent_care', NULL, 'Subcutaneous Fluid Therapy', array['SQ Fluids'], 'both', 54),
  ('urgent_care', NULL, 'Intravenous Fluid Therapy', array['IV Fluids'], 'both', 55),
  ('urgent_care', NULL, 'Wound Cleaning & Bandaging', array['Wound Management'], 'both', 56),
  ('urgent_care', NULL, 'Abscess Drainage & Flush', array['Abscess Lancing'], 'both', 57),
  ('urgent_care', NULL, 'Aural Flush (Sedated Ear Cleaning)', array['Deep Ear Flush'], 'both', 58),
  ('urgent_care', NULL, 'Fluorescein Eye Stain', array['Eye Stain', 'Corneal Stain'], 'both', 59),
  ('urgent_care', NULL, 'Tonometry (Eye Pressure)', array['IOP Measurement'], 'both', 60),
  ('urgent_care', NULL, 'Emesis Induction (Decontamination)', array['Induced Vomiting'], 'both', 61),
  ('urgent_care', NULL, 'Toxin Decontamination (Gastric Lavage / Charcoal)', array['Decontamination', 'Activated Charcoal'], 'both', 62),
  ('urgent_care', NULL, 'Anal Sac Abscess Treatment', array[]::text[], 'both', 63),
  ('urgent_care', NULL, 'Enema / Constipation Management', array['Constipation Treatment'], 'both', 64),
  ('urgent_care', NULL, 'Urinary Catheterization (Unblocking)', array['Urethral Unblocking', 'Bladder Catheterization'], 'cat', 65),
  ('urgent_care', NULL, 'Blood Glucose Monitoring', array['BG Check'], 'both', 66),
  ('surgery', NULL, 'Spay (Ovariohysterectomy)', array['OHE', 'Spay Surgery'], 'both', 67),
  ('surgery', NULL, 'Neuter (Orchiectomy)', array['Castration', 'Neuter Surgery'], 'both', 68),
  ('surgery', NULL, 'Mass / Tumor Removal (Lumpectomy)', array['Mass Excision', 'Tumor Removal'], 'both', 69),
  ('surgery', NULL, 'Laceration / Wound Repair', array['Wound Closure', 'Suturing'], 'both', 70),
  ('surgery', NULL, 'Abscess Surgery / Drain Placement', array[]::text[], 'both', 71),
  ('surgery', NULL, 'Foreign Body Removal (Gastrotomy / Enterotomy)', array['GI Foreign Body', 'Intestinal Surgery'], 'both', 72),
  ('surgery', NULL, 'Cystotomy (Bladder Stone Removal)', array['Bladder Surgery', 'Urolith Removal'], 'both', 73),
  ('surgery', NULL, 'Exploratory Laparotomy', array['Exploratory Surgery'], 'both', 74),
  ('surgery', NULL, 'Gastropexy (GDV Prevention)', array['Stomach Tack'], 'dog', 75),
  ('surgery', NULL, 'Splenectomy', array['Spleen Removal'], 'both', 76),
  ('surgery', NULL, 'Hernia Repair (Umbilical / Inguinal)', array['Herniorrhaphy'], 'both', 77),
  ('surgery', NULL, 'Enucleation (Eye Removal)', array[]::text[], 'both', 78),
  ('surgery', NULL, 'Cherry Eye Repair (Third Eyelid Gland)', array['Prolapsed Gland Replacement'], 'dog', 79),
  ('surgery', NULL, 'Entropion / Eyelid Repair', array['Eyelid Surgery'], 'both', 80),
  ('surgery', NULL, 'Aural Hematoma Repair', array['Ear Hematoma Surgery'], 'both', 81),
  ('surgery', NULL, 'Limb Amputation', array['Amputation'], 'both', 82),
  ('surgery', NULL, 'Tail Amputation', array['Tail Docking (Medical)'], 'both', 83),
  ('surgery', NULL, 'Dewclaw Removal', array['Dewclaw Excision'], 'dog', 84),
  ('surgery', NULL, 'Anal Sacculectomy', array['Anal Gland Removal'], 'both', 85),
  ('surgery', NULL, 'Skin / Organ Biopsy', array['Punch Biopsy', 'Liver Biopsy', 'Intestinal Biopsy'], 'both', 86),
  ('dental', NULL, 'Dental Prophylaxis / COHAT', array['Dental Cleaning', 'COHAT', 'Dentistry'], 'both', 87),
  ('dental', NULL, 'Dental Charting', array[]::text[], 'both', 88),
  ('dental', NULL, 'Simple (Closed) Extraction', array['Tooth Extraction'], 'both', 89),
  ('dental', NULL, 'Surgical (Open) Extraction', array['Complex Extraction', 'Flap Extraction'], 'both', 90),
  ('dental', NULL, 'Feline Tooth Resorption Extraction', array['FORL Extraction', 'TR Extraction'], 'cat', 91),
  ('dental', NULL, 'Gingival Flap / Periodontal Surgery', array['Periodontal Treatment'], 'both', 92),
  ('dental', NULL, 'Oral Mass Removal / Biopsy', array['Oral Tumor Removal'], 'both', 93),
  ('dental', NULL, 'Oronasal Fistula Repair', array[]::text[], 'both', 94),
  ('laser', NULL, 'Therapeutic Laser - Single Session', array['Laser Therapy', 'Cold Laser'], 'both', 95),
  ('laser', NULL, 'Therapeutic Laser - Package / Series', array['Laser Package'], 'both', 96),
  ('laser', NULL, 'Post-Surgical Laser Therapy', array[]::text[], 'both', 97),
  ('laser', NULL, 'Chronic Pain / Arthritis Laser Therapy', array['Arthritis Laser'], 'both', 98),
  ('euthanasia', NULL, 'Euthanasia (Canine)', array['Humane Euthanasia'], 'dog', 99),
  ('euthanasia', NULL, 'Euthanasia (Feline)', array['Humane Euthanasia'], 'cat', 100),
  ('euthanasia', NULL, 'Quality of Life Consultation', array['End-of-Life Consultation', 'Hospice Consult'], 'both', 101)
on conflict (category, name) do nothing;
