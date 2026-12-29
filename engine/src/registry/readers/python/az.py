import importlib.abc, importlib.machinery, json, logging, os, re, sys, tempfile, warnings
from unittest.mock import MagicMock
warnings.filterwarnings('ignore')
logging.disable(logging.CRITICAL)
from azure.cli.core import extension, get_default_cli
from azure.cli.core.file_util import create_invoker_and_load_cmds_and_args, get_all_help
from azure.cli.core.commands import AzCliCommand
from azure.cli.core.commands.events import EVENT_INVOKER_PRE_LOAD_ARGUMENTS
LONGEST = 200
REMOTE = re.compile(r'(?i)(^|[^a-z])(path|folder|directory|dir)s?$')
LOCAL = re.compile(r'(?i)\b(files?|local|disk)\b')
SHORTHAND = re.compile(r'\s*Support shorthand-syntax, json-file and yaml-file\. Try "\?\?" to show more\.?')
BOOLEAN = {'0', '1', 'f', 'false', 'n', 'no', 't', 'true', 'y', 'yes'}

class Absent(importlib.abc.MetaPathFinder, importlib.abc.Loader):
    def find_spec(self, name, path, target=None):
        frame = sys._getframe(1)
        while frame and 'importlib' in frame.f_code.co_filename: frame = frame.f_back
        wanted = frame and '/azext_' in frame.f_code.co_filename or isinstance(sys.modules.get(name.rpartition('.')[0]), MagicMock)
        if not wanted or name.startswith(('azure.cli', 'azext_')): return None
        return importlib.machinery.ModuleSpec(name, self, is_package=True)
    def create_module(self, spec):
        module = MagicMock(name=spec.name)
        module.__path__, module.__spec__, module.__name__ = [], spec, spec.name
        return module
    def exec_module(self, module): pass

FLAGS = ('store_true', 'store_false', 'store_const', 'count')
broken = []
load = AzCliCommand.load_arguments
def careful(self):
    try: load(self)
    except Exception as error: broken.append(f'{self.name}: {error!r}')
AzCliCommand.load_arguments = careful

def text(value):
    value = re.sub(r'\s+', ' ', re.sub(r'<[^>]+>(?=.*</)|</[^>]+>', '', SHORTHAND.sub('', value or ''))).replace('`', '').strip()
    out = ''
    for sentence in re.split(r'(?<=[a-z\)\'"0-9]\.)\s+(?=[A-Z])', value):
        if out and len(out) + len(sentence) > LONGEST: break
        out = f'{out} {sentence}'.strip()
    return out.rstrip('.') if out else None


def names(source):
    found = [str(name).strip() for name in source if str(name).startswith('-')]
    return ', '.join(sorted(dict.fromkeys(found), key=lambda name: not name.startswith('--')))

def read():
    cli = get_default_cli()
    def guard(_, commands_loader, **kwargs):
        for loader in {id(one): one for many in commands_loader.cmd_to_loader_map.values() for one in many}.values():
            def careful(command, own=loader.load_arguments, loader=loader):
                try: own(command)
                except Exception as error: broken.append(f'{type(loader).__name__}: {error!r}')
            loader.load_arguments = careful
    cli.register_event(EVENT_INVOKER_PRE_LOAD_ARGUMENTS, guard)
    create_invoker_and_load_cmds_and_args(cli)
    table = cli.invocation.commands_loader.command_table
    root = {'name': 'az', 'about': 'Manage Azure resources', 'options': {}, 'commands': {}}
    for page in get_all_help(cli):
        if not page.command or page.deprecate_info and page.deprecate_info.hidden: continue
        node = root
        for word in page.command.split(): node = node.setdefault('commands', {}).setdefault(word, {})
        about = text(page.short_summary)
        if about: node['about'] = about
        if page.type != 'command': continue
        command = table.get(page.command)
        settings = {}
        for argument in (command.arguments if command else {}).values():
            for option in argument.type.settings.get('options_list') or []: settings[str(getattr(option, 'target', option))] = argument.type.settings
        for item in page.parameters:
            if item.deprecate_info and getattr(item.deprecate_info, 'hidden', False): continue
            common = item.group_name == 'Global Arguments'
            key = names(item.name_source)
            own = next((settings[name] for name in key.split(', ') if name in settings), {})
            entry = {}
            words = text(' '.join(filter(None, [item.short_summary, item.long_summary])))
            if words: entry['about'] = words
            action = own.get('action')
            flag = action in FLAGS or common and not any(name in ('--output', '--query', '--subscription') for name in key.split(', '))
            if not flag:
                value = {'name': (key.split(', ')[0] or str(item.name_source[0])).lstrip('-').strip('<>').lower()}
                if len(value['name']) > 60: value['name'] = 'value'
                if REMOTE.search(value['name']) and not LOCAL.search(words or ''): value['values'] = []
                if item.choices: value['choices'] = sorted({str(choice) for choice in item.choices})
                if set(value.get('choices', [])) == BOOLEAN: value['choices'] = ['true', 'false']
                if own.get('nargs') in ('+', '*'): value['many'] = True
                if own.get('nargs') in ('?', '*'): value['optional'] = True
                if not key and not item.required: value['optional'] = True
            if not key:
                if words: value['about'] = words
                node.setdefault('args', []).append(value)
                continue
            if not flag: entry['args'] = [value]
            if common and '--subscription' not in key: root['options'][key] = {**entry, 'inherited': True}
            else: node.setdefault('options', {})[key] = entry
    for line in broken: print(line[:200], file=sys.stderr)
    return root


def missing(known, found):
    for word, node in found.get('commands', {}).items():
        mine = known.setdefault('commands', {})
        if word in mine: missing(mine[word], node)
        else: mine[word] = node

file = tempfile.NamedTemporaryFile(mode='w+')
if os.fork() == 0:
    json.dump(read(), file)
    file.flush()
    os._exit(0)
if os.wait()[1] != 0: sys.exit('the commands of azure-cli could not be read')
file.seek(0)
known = json.load(file)
extensions = os.environ.get('EXTENSIONS')
if extensions and os.path.isdir(extensions):
    sys.meta_path.append(Absent())
    extension.DEV_EXTENSION_SOURCES[:] = [extensions]
    missing(known, read())
json.dump(known, sys.stdout)
