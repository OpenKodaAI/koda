import { configure } from '@testing-library/react';
import { PATIENCE } from './patience';

/** The same for `findBy…` and `waitFor` of the tests of the interface. Only loaded on CI. */
if (PATIENCE !== undefined) configure({ asyncUtilTimeout: PATIENCE });
