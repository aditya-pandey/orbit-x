-- Clean starter segment copy for the standalone Facet console UI.
UPDATE segments
   SET description = 'Unknown visitors who clicked book in the last 30 days.'
 WHERE name = 'Clicked but never signed in'
   AND description LIKE '%Adobe:%';
