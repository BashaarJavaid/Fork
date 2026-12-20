import Resolver from '@forge/resolver';
import { registerFork } from './fork';

export const handler = registerFork(new Resolver()).getDefinitions();
