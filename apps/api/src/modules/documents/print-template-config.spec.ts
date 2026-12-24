import { fill, standardTemplate, TemplateConfig, withDefaults } from './print-template-config';

describe('fill', () => {
  it('fills merge fields and drops a line whose fields are all empty', () => {
    const merge = { 'Document.number': 'QT/1', 'Document.validUntil': '', 'Account.name': 'Contoso' };
    expect(fill('Quote {{Document.number}}\nValid until {{ Document.validUntil }}\nFor {{Account.name}} ({{Contact.name}})\nThank you', merge))
      .toBe('Quote QT/1\nFor Contoso ()\nThank you');
    expect(fill('', merge)).toBe('');
  });
});

describe('templates', () => {
  it('has a valid standard layout for each module', () => {
    for (const m of ['QUOTE', 'SALES_ORDER', 'INVOICE'] as const) expect(TemplateConfig.safeParse(standardTemplate(m)).success).toBe(true);
    expect(standardTemplate('INVOICE').title).toBe('PROFORMA INVOICE');
  });

  it('reads an older design with the standard values for what it lacks', () => {
    const t = withDefaults('QUOTE', { title: 'OFFER', sections: { logo: false } });
    expect(t).toMatchObject({ title: 'OFFER', font: 'Helvetica', sections: { logo: false, billTo: true } });
    expect(withDefaults('QUOTE', { columns: [] }).columns.length).toBeGreaterThan(0); // invalid: the standard layout
  });
});
