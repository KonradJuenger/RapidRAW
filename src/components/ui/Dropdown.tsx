import { useState, useEffect, useLayoutEffect, useRef, useMemo, CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, ChevronDown } from 'lucide-react';
import Input from './Input';
import Text from './Text';
import { TEXT_COLOR_KEYS, TextColors, TextVariants, TextWeights } from '../../types/typography';
import clsx from 'clsx';

const MENU_GAP = 8;

export interface OptionItem<T extends React.Key> {
  label: string;
  value: T;
  disabled?: boolean;
}

interface DropdownProps<T extends React.Key> {
  ariaLabel?: string;
  className?: string;
  onChange: (value: T) => void;
  options: Array<OptionItem<T>>;
  placeholder?: string;
  searchPlaceholder?: string;
  value: T | null;
  disabled?: boolean;
  triggerClassName?: string;
  searchable?: boolean;
}

const Dropdown = <T extends React.Key>({
  ariaLabel,
  className = '',
  onChange,
  options,
  placeholder = 'Select an option',
  searchPlaceholder = 'Filter options...',
  value,
  disabled = false,
  triggerClassName = '',
  searchable = false,
}: DropdownProps<T>) => {
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const initialOptionDirection = useRef<1 | -1 | null>(null);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
  const [opensUp, setOpensUp] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [typedSearch, setTypedSearch] = useState(false);
  const showSearch = searchable || typedSearch;
  const selectedOption = options.find((opt) => opt.value === value) || null;

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!dropdownRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      setSearchTerm('');
      setTypedSearch(false);
    }
  }, [isOpen]);

  const handleSelect = (option: OptionItem<T>) => {
    if (disabled || option.disabled) return;
    onChange(option.value);
    setIsOpen(false);
    triggerRef.current?.focus();
  };

  const focusOption = (direction: 1 | -1) => {
    const options = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('button[role="option"]:enabled') ?? [],
    );
    if (!options.length) return;
    const current = options.findIndex((option) => option === document.activeElement);
    const next =
      current < 0 && direction === -1 ? options.length - 1 : (current + direction + options.length) % options.length;
    options[next].focus();
  };

  const filteredOptions = useMemo(() => {
    if (!searchTerm) return options;
    return options.filter((opt) => opt.label.toLowerCase().includes(searchTerm.toLowerCase()));
  }, [options, searchTerm]);

  useLayoutEffect(() => {
    if (!isOpen) {
      return;
    }

    const place = () => {
      const trigger = dropdownRef.current?.getBoundingClientRect();
      if (!trigger) {
        return;
      }
      const height = menuRef.current?.offsetHeight ?? 0;
      const up = trigger.bottom + MENU_GAP + height > window.innerHeight && trigger.top - MENU_GAP - height >= 0;
      setOpensUp(up);
      setMenuStyle({
        left: trigger.left,
        width: trigger.width,
        ...(up ? { bottom: window.innerHeight - trigger.top + MENU_GAP } : { top: trigger.bottom + MENU_GAP }),
      });
    };

    place();
    if (initialOptionDirection.current !== null) {
      focusOption(initialOptionDirection.current);
      initialOptionDirection.current = null;
    }
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [isOpen, filteredOptions.length, showSearch]);

  const isPrintableKey = (e: React.KeyboardEvent<Element>): boolean => {
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    return e.key.length === 1;
  };

  const handleContainerKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && isOpen) {
      e.stopPropagation();
      setIsOpen(false);
      triggerRef.current?.focus();
      return;
    }

    if (!disabled && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.stopPropagation();
      e.preventDefault();
      const direction = e.key === 'ArrowDown' ? 1 : -1;
      if (isOpen) {
        focusOption(direction);
      } else {
        initialOptionDirection.current = direction;
        setIsOpen(true);
      }
      return;
    }

    if (e.key === 'Enter' || e.key === ' ') {
      const target = e.target;
      if (e.key === ' ' && target === searchInputRef.current) return;
      e.stopPropagation();
      if (target instanceof HTMLButtonElement && target.getAttribute('role') === 'option') {
        e.preventDefault();
        target.click();
      } else if (e.key === 'Enter' && isOpen && filteredOptions.length === 1 && target === searchInputRef.current) {
        e.preventDefault();
        handleSelect(filteredOptions[0]);
      }
      return;
    }

    if (e.target === searchInputRef.current || disabled) return;

    if (isPrintableKey(e)) {
      e.stopPropagation();
      e.preventDefault();

      setIsOpen(true);
      setTypedSearch(true);
      setSearchTerm((prev) => prev + e.key);
    }
  };

  return (
    <div className={`relative ${className}`} ref={dropdownRef} onKeyDown={handleContainerKeyDown}>
      <button
        ref={triggerRef}
        aria-label={ariaLabel && selectedOption ? `${ariaLabel}, ${selectedOption.label}` : ariaLabel}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        disabled={disabled}
        className={clsx(
          'w-full border border-border-color rounded-md px-3 mr-4 py-2 flex justify-between items-center text-left disabled:opacity-50 disabled:cursor-not-allowed',
          'focus:ring-accent focus:border-accent focus:outline-hidden focus:ring-2',
          triggerClassName || 'bg-surface',
        )}
        onClick={() => setIsOpen(!isOpen)}
        type="button"
      >
        <Text as="span" variant={TextVariants.label} color={TextColors.primary} className="truncate">
          {selectedOption ? selectedOption.label : placeholder}
        </Text>
        <ChevronDown
          className={`shrink-0 ${TEXT_COLOR_KEYS[TextColors.secondary]} transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}
          size={20}
        />
      </button>

      {createPortal(
        <AnimatePresence>
          {isOpen && (
            <motion.div
              ref={menuRef}
              animate={{ opacity: 1, scale: 1 }}
              className={clsx('fixed z-60', opensUp ? 'origin-bottom-right' : 'origin-top-right')}
              data-dropdown-menu
              exit={{ opacity: 0, scale: 0.95 }}
              initial={{ opacity: 0, scale: 0.95 }}
              onMouseDown={(e) => e.stopPropagation()}
              style={menuStyle}
              transition={{ duration: 0.1, ease: 'easeOut' }}
            >
              <div
                aria-orientation="vertical"
                className="bg-surface/95 backdrop-blur-md rounded-lg shadow-xl p-2 max-h-80 overflow-y-auto"
                role="listbox"
              >
                {showSearch && (
                  <Input
                    ref={searchInputRef}
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder={searchPlaceholder}
                    autoFocus={true}
                    className="mb-2"
                  />
                )}

                {filteredOptions.map((option: OptionItem<T>) => {
                  const isSelected = value === option.value;
                  return (
                    <button
                      key={option.value}
                      onClick={() => handleSelect(option)}
                      disabled={option.disabled}
                      className={clsx(
                        'w-full text-left px-3 py-2 rounded-md flex items-center justify-between',
                        'transition-colors duration-150 focus-visible:bg-bg-primary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
                        {
                          'bg-bg-primary': isSelected,
                          'hover:bg-bg-primary': !option.disabled,
                          'opacity-40 cursor-not-allowed': option.disabled,
                        },
                      )}
                      role="option"
                      aria-selected={isSelected}
                    >
                      <Text
                        color={TextColors.primary}
                        weight={isSelected ? TextWeights.semibold : TextWeights.normal}
                        className="min-w-0 [overflow-wrap:anywhere]"
                      >
                        {option.label}
                      </Text>
                      {isSelected && <Check size={16} className={TEXT_COLOR_KEYS[TextColors.primary]} />}
                    </button>
                  );
                })}
              </div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </div>
  );
};

export default Dropdown;
